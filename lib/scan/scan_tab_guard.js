import {log, scanTraceActive} from '/lib/util/log.js';

// Tabs the scanner opened to render a page. Ad scripts on some sites open
// pop-under tabs/windows from them, or close the scan window and reopen the
// site elsewhere; those stray tabs must never be left behind in the user's
// window.
const guardedTabs = new Set();
let listening = false;

function closeOpenedByScan(tab) {
  if (tab && tab.openerTabId != null && guardedTabs.has(tab.openerTabId)) {
    // Reopened by a container add-on in another container: learn it.
    const scan = pending.get(tab.openerTabId);
    if (scan && !scan.reopened && tab.cookieStoreId && tab.cookieStoreId !== scan.store) {
      scan.reopened = tab.cookieStoreId;
      learnContainer(scan.host, tab.cookieStoreId).catch(() => {});
    }
    log(`Closing tab ${tab.id} opened by scan tab ${tab.openerTabId} (pop-under/new window from the page).`);
    browser.tabs.remove(tab.id).catch(() => {});
  }
}

/**
 * Stop a scan tab's page from opening or closing windows, and close any tab
 * it opens anyway.
 *
 * @param {number} tabId - Tab the scanner created.
 * @returns {Function} Call when the scan of that tab is finished.
 */
export function guardScanTab(tabId) {
  guardedTabs.add(tabId);
  if (!listening) {
    browser.tabs.onCreated.addListener(closeOpenedByScan);
    listening = true;
  }
  return () => guardedTabs.delete(tabId);
}

// Page-world overrides (Firefox content-script API): window.open returns null
// and window.close does nothing, so ad scripts cannot spawn pop-unders or
// close the scan window.
const BLOCK_POPUPS_JS = `(() => {
  try {
    const w = window.wrappedJSObject;
    w.open = exportFunction(function () { return null; }, window);
    w.close = exportFunction(function () {}, window);
  } catch (e) {}
  return true;
})()`;

/**
 * Apply the page-world pop-up block to a scan tab. Safe to call repeatedly
 * (after each load); failures are ignored.
 *
 * @param {number} tabId - Tab the scanner created.
 */
export async function blockPagePopups(tabId) {
  try {
    await browser.tabs.executeScript(tabId, {code: BLOCK_POPUPS_JS, runAt: 'document_start'});
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// URS_SCAN_IN_SITE_CONTAINER_V1
// Container add-ons (Containerise, Multi-Account Containers) close a tab that
// opens a site outside its assigned container and reopen it in the container,
// in the user's main window. The scanner then loses its tab and the reopened
// tabs pile up. Learn the container a site is reopened in, close the reopened
// tab, and open later scan tabs/windows directly in that container.

const STORE_KEY = 'scanContainerByHost';
let containerMap = null;
const pending = new Map();   // scan tabId -> {host, store, until, reopened}

const hostOf = url => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
};

async function loadContainers() {
  if (containerMap) return containerMap;
  try {
    const stored = await browser.storage.local.get(STORE_KEY);
    containerMap = stored[STORE_KEY] || {};
  } catch (e) {
    containerMap = {};
  }
  return containerMap;
}

async function learnContainer(host, store) {
  const map = await loadContainers();
  if (map[host] === store) return;
  map[host] = store;
  log(`Scans of ${host} will open in container ${store} (a container add-on reopened the scan tab there).`);
  try { await browser.storage.local.set({[STORE_KEY]: map}); } catch (e) {}
}

/**
 * @param {string} url - Page about to be scanned.
 * @returns {Promise<?string>} cookieStoreId to open the scan in, or null.
 */
export async function scanContainerFor(url) {
  const map = await loadContainers();
  return map[hostOf(url)] || null;
}

/**
 * Forget a container that no longer works (deleted container).
 * @param {string} url - Page whose container failed.
 */
export async function forgetScanContainer(url) {
  const map = await loadContainers();
  delete map[hostOf(url)];
  try { await browser.storage.local.set({[STORE_KEY]: map}); } catch (e) {}
}

async function checkReopen(newTab) {
  if (!pending.size || (newTab.openerTabId != null && guardedTabs.has(newTab.openerTabId))) return;
  for (const delay of [150, 500, 1200, 2500]) {
    await new Promise(r => setTimeout(r, delay));
    let tab;
    try { tab = await browser.tabs.get(newTab.id); } catch (e) { return; }
    const host = hostOf(tab.url || '');
    if (!host) continue;
    for (const [scanTabId, scan] of pending) {
      if (Date.now() > scan.until || scan.reopened) continue;
      if (host === scan.host && tab.cookieStoreId && tab.cookieStoreId !== scan.store &&
          tab.id !== scanTabId) {
        scan.reopened = tab.cookieStoreId;
        await learnContainer(host, tab.cookieStoreId);
        log(`Closing tab ${tab.id}: the scan tab ${scanTabId} was reopened in container ${tab.cookieStoreId}.`);
        browser.tabs.remove(tab.id).catch(() => {});
        return;
      }
    }
    return;
  }
}

/**
 * Watch a new scan tab for being reopened in another container.
 *
 * @param {object} tab - The scan tab as created.
 * @param {string} url - Page being scanned.
 * @returns {Function} Call when the scan is finished.
 */
export function watchContainerReopen(tab, url) {
  pending.set(tab.id, {host: hostOf(url), store: tab.cookieStoreId || 'firefox-default',
    until: Date.now() + 20000, reopened: null});
  if (!listening) {
    browser.tabs.onCreated.addListener(closeOpenedByScan);
    listening = true;
  }
  return () => pending.delete(tab.id);
}

/**
 * @param {number} tabId - Scan tab.
 * @returns {?string} Container the scan tab was reopened in, if it was.
 */
export function reopenedContainer(tabId) {
  const scan = pending.get(tabId);
  return scan ? scan.reopened : null;
}

browser.tabs.onCreated.addListener(tab => { checkReopen(tab).catch(() => {}); });

// ---------------------------------------------------------------------------
// Scan log: while a page is being scanned, record every tab opened, closed or
// moved in the browser (by anything: the scanner, the site, other add-ons).
const describeTab = tab => `tab ${tab.id} window ${tab.windowId} index ${tab.index} ` +
  `container ${tab.cookieStoreId || '?'} opener ${tab.openerTabId != null ? tab.openerTabId : '-'}` +
  `${guardedTabs.has(tab.id) ? ' (scan tab)' : ''} ${tab.url || ''}`;

browser.tabs.onCreated.addListener(tab => {
  if (!scanTraceActive()) return;
  log(`TAB OPENED: ${describeTab(tab)}`);
  // The address is often filled in a moment later.
  setTimeout(() => {
    if (!scanTraceActive()) return;
    browser.tabs.get(tab.id).then(t => log(`TAB ${t.id} now: ${t.url} (container ${t.cookieStoreId})`))
      .catch(() => log(`TAB ${tab.id} already closed`));
  }, 1500);
});
browser.tabs.onRemoved.addListener((tabId, info) => {
  if (!scanTraceActive()) return;
  log(`TAB CLOSED: tab ${tabId} window ${info.windowId}${info.isWindowClosing ? ' (window closing)' : ''}` +
    `${guardedTabs.has(tabId) ? ' (scan tab)' : ''}`);
});
browser.tabs.onAttached.addListener((tabId, info) => {
  if (!scanTraceActive()) return;
  log(`TAB MOVED: tab ${tabId} into window ${info.newWindowId} index ${info.newPosition}`);
});
browser.windows.onCreated.addListener(win => {
  if (!scanTraceActive()) return;
  log(`WINDOW OPENED: window ${win.id} type ${win.type}`);
});
browser.windows.onRemoved.addListener(windowId => {
  if (!scanTraceActive()) return;
  log(`WINDOW CLOSED: window ${windowId}`);
});
