import {log} from '/lib/util/log.js';

// UPDATESCAN_SITE_STATE_KEEPER_V1
//
// Some sites (age-gates, login walls) remember you with a cookie or a
// localStorage value that has no real expiry of its own - it only lives
// until the browser closes or the user clears cookies/cache/site data. When
// that happens the site forgets you and shows its gate/login again. For a
// page the user has explicitly opted in (Page.keepSiteState === true) this
// module:
//  - snapshots every COOKIE seen for that page's domain into the
//    extension's OWN storage (which a browser "clear cookies/cache" action
//    never touches), via the browser.cookies API, and re-applies any that
//    go missing;
//  - snapshots every localStorage key/value a watched site's own pages
//    report (via the static content script site_storage_reporter.js), and
//    keeps a per-host content script registered at document_start that
//    fills in any of those keys that localStorage no longer has, BEFORE the
//    site's own page scripts run (document_start always runs ahead of the
//    page's own DOM/scripts), so a gate driven by localStorage never even
//    flashes.
// Neither mechanism ever overwrites a value the site has already re-set
// with something fresh - only what's actually missing gets filled in.

const COOKIE_PREFIX = 'cookiekeeper:';
const STORAGE_PREFIX = 'cookiekeeper:localstorage:';

/**
 * @param {string} url - Page URL.
 * @returns {?string} Bare hostname (no "www."), or null if url is invalid.
 */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (e) {
    return null;
  }
}

function cookieStorageKey(host) {
  return COOKIE_PREFIX + host;
}

function localStorageKey(host) {
  return STORAGE_PREFIX + host;
}

/**
 * Save every cookie currently set for a host into extension storage.
 *
 * @param {string} host
 */
async function snapshotCookiesForHost(host) {
  if (!host) return;
  let cookies;
  try {
    cookies = await browser.cookies.getAll({domain: host});
  } catch (e) {
    log(`Site State Keeper: could not read cookies for ${host}: ${e}`);
    return;
  }
  if (!cookies.length) return;

  const saved = cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    storeId: c.storeId,
  }));
  await browser.storage.local.set({[cookieStorageKey(host)]: saved});
}

/**
 * Re-apply any previously-snapshotted cookies for a host that are not
 * currently present (left alone if the site has already re-set them with a
 * new value - this only fills in what is missing).
 *
 * @param {string} host
 */
export async function restoreCookiesForHost(host) {
  if (!host) return;
  const key = cookieStorageKey(host);
  const stored = await browser.storage.local.get(key);
  const saved = stored[key];
  if (!saved || !saved.length) return;

  let current;
  try {
    current = await browser.cookies.getAll({domain: host});
  } catch (e) {
    log(`Site State Keeper: could not read cookies for ${host}: ${e}`);
    return;
  }
  const currentNames = new Set(current.map((c) => c.name));

  for (const c of saved) {
    if (currentNames.has(c.name)) continue;
    const url = (c.secure ? 'https://' : 'http://') +
      c.domain.replace(/^\./, '') + c.path;
    try {
      await browser.cookies.set({
        url,
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        storeId: c.storeId,
      });
      log(`Site State Keeper: restored cookie "${c.name}" for ${host}`);
    } catch (e) {
      log(`Site State Keeper: could not restore cookie "${c.name}" for ${host}: ${e}`);
    }
  }
}

// host -> {restorer: RegisteredContentScript}. The restorer is re-registered
// (unregister then register again) every time the saved localStorage map for
// that host changes, so its baked-in values stay current.
const storageRestorers = new Map();

/**
 * (Re)register the document_start content script that fills in a host's
 * saved localStorage keys, baking the current saved values directly into
 * the script so nothing has to be looked up asynchronously at page-load
 * time (which would be too late to beat the page's own scripts).
 *
 * @param {string} host
 */
async function updateStorageRestorer(host) {
  const existing = storageRestorers.get(host);
  if (existing) {
    try {
      await existing.unregister();
    } catch (e) { /* already gone */ }
    storageRestorers.delete(host);
  }

  const key = localStorageKey(host);
  const stored = await browser.storage.local.get(key);
  const map = stored[key];
  if (!map || !Object.keys(map).length) return;

  const code = `try{var m=${JSON.stringify(map)};var filled=[];for(var k in m){` +
    `if(localStorage.getItem(k)===null){localStorage.setItem(k,m[k]);filled.push(k);}}` +
    `if(filled.length&&browser&&browser.runtime)browser.runtime.sendMessage(` +
    `{type:'usr-site-storage-restored',host:location.hostname,filled:filled}).catch(function(){});` +
    `}catch(e){}`;

  try {
    const restorer = await browser.contentScripts.register({
      matches: [`*://${host}/*`, `*://*.${host}/*`],
      js: [{code}],
      runAt: 'document_start',
      allFrames: false,
    });
    storageRestorers.set(host, {restorer});
    log(`Site State Keeper: localStorage restorer registered for ${host} (keys: ${Object.keys(map).join(', ')})`);
  } catch (e) {
    log(`Site State Keeper: could not register localStorage restorer for ${host}: ${e}`);
  }
}

async function unregisterStorageRestorer(host) {
  const existing = storageRestorers.get(host);
  if (!existing) return;
  try {
    await existing.restorer.unregister();
  } catch (e) { /* already gone */ }
  storageRestorers.delete(host);
}

/**
 * Called from background.js whenever the static reporter content script
 * (site_storage_reporter.js) sends in what a page's localStorage currently
 * holds. Only kept for hosts that are actually being watched; merged in (a
 * value the site just refreshed replaces the old one, so a new confirmation
 * timestamp is always the one the restorer hands back next time).
 *
 * @param {string} host
 * @param {object} data - key/value map read from the page's localStorage.
 */
export async function recordLocalStorageReport(host, data) {
  if (!host || !data) return;
  if (!watchedHosts.has(host)) {
    log(`Site State Keeper: got a localStorage report for ${host}, but it is ` +
      `not a watched host (watching: ${[...watchedHosts].join(', ') || '(none)'}) - ignored`);
    return;
  }
  const key = localStorageKey(host);
  const stored = await browser.storage.local.get(key);
  const merged = {...(stored[key] || {}), ...data};
  await browser.storage.local.set({[key]: merged});
  log(`Site State Keeper: learned localStorage for ${host}: ${Object.keys(merged).join(', ')}`);
  await updateStorageRestorer(host);
}

let watchedHosts = new Set();
let listenerBound = false;

function handleCookieChanged({removed, cookie, cause}) {
  const host = cookie.domain.replace(/^\./, '');
  if (!watchedHosts.has(host)) return;
  if (!removed) {
    snapshotCookiesForHost(host).catch(() => {});
    return;
  }
  // "overwrite"/"expired_overwrite" fire right before the site sets a fresh
  // value of its own; the add event that follows will snapshot that new
  // value, so restoring the one being replaced here would only race it.
  if (cause === 'overwrite' || cause === 'expired_overwrite') return;
  // Anything else (explicit clear, natural expiry, eviction) means the
  // cookie is genuinely gone. Put the last known value straight back so
  // ordinary browsing recovers immediately, not just at the next scan or
  // browser start-up.
  restoreCookiesForHost(host).catch(() => {});
}

/**
 * Recompute which hosts have at least one saved page opted in, snapshot
 * their current cookies, and restore anything already missing. Also drops
 * the localStorage restorer for any host that is no longer watched.
 *
 * @param {PageStore} pageStore
 */
export async function refreshWatchedHosts(pageStore) {
  const hosts = new Set();
  for (const page of pageStore.getPageList()) {
    if (page && page.keepSiteState === true) {
      const host = hostOf(page.url);
      if (host) hosts.add(host);
    }
  }
  const previous = watchedHosts;
  watchedHosts = hosts;
  log(`Site State Keeper: watching [${[...hosts].join(', ') || '(none)'}] ` +
    `(${pageStore.getPageList().length} saved page(s) total)`);
  for (const host of previous) {
    if (!hosts.has(host)) await unregisterStorageRestorer(host);
  }
  for (const host of hosts) {
    await snapshotCookiesForHost(host);
    await restoreCookiesForHost(host);
    await updateStorageRestorer(host);
  }
}

/**
 * Start watching cookie changes for opted-in hosts and do an initial
 * snapshot+restore pass. Call once at background start-up.
 *
 * @param {PageStore} pageStore
 */
export async function startCookieKeeper(pageStore) {
  if (!listenerBound) {
    browser.cookies.onChanged.addListener(handleCookieChanged);
    listenerBound = true;
  }
  await refreshWatchedHosts(pageStore);
}

/**
 * Called right before scanning a page: if it has opted in, make sure any
 * previously-known cookies for its domain are present first. (The
 * localStorage restorer does not need this - it is a standing content
 * script registration that applies to every page load on the host,
 * including the hidden tab a Dynamic/Popup scan opens.)
 *
 * @param {Page} page
 */
export async function restoreCookiesBeforeScan(page) {
  if (!page || page.keepSiteState !== true) return;
  const host = hostOf(page.url);
  if (host) await restoreCookiesForHost(host);
}
