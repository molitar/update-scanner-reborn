import {getDynamicScanBudgetMs} from './dynamic_budget.js';
// URS_AUTOMATIC_SEQUENTIAL_V1 — manual and locked modes use legacy logic.
import {Page} from '/lib/page/page.js';
import {log} from '/lib/util/log.js';
import {fetchRenderedHtml} from './fetch_rendered.js';
import {fetchPopupRenderedHtml} from './fetch_popup_rendered.js';

// Examine repeated card siblings instead of counting only images already in DOM.
// Uncertain pages are escalated rather than accepted as complete.
export function inspectAutomaticCapture(html, pageUrl = '', options = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  // URS_STANDARD_STRICT_V1 — Standard validation uses the original strict 5.3.0.119 rules:
  // menu pictures count, tiny embedded SVG/GIF are placeholders, navigation lists are
  // checked, and excluded parts are NOT removed before judging completeness (removing
  // them could hide missing content). Rendered (Dynamic) captures keep the newer tolerances.
  const STRICT = options.standard === true;
  const rawParts = (!STRICT && Array.isArray(options.monitorParts)) ? options.monitorParts : [];
  const ignoreParts = rawParts.filter(p => p && typeof p.selector === 'string' &&
    (!p.kind || p.kind === 'exclude') && !p.selector.startsWith(':usr'));
  const includeParts = rawParts.filter(p => p && p.kind === 'include' &&
    typeof p.selector === 'string' && !p.selector.startsWith(':usr'));
  const includedNodes = new Set();
  for (const part of includeParts) {
    try { doc.querySelectorAll(part.selector).forEach(el => includedNodes.add(el)); }
    catch (_) { /* invalid selector has no effect */ }
  }
  // Remove excluded/ignored content from a comparison copy, NOT the saved page.
  // Includes restrict validation when a matching scope is present.
  for (const part of ignoreParts) {
    try { doc.querySelectorAll(part.selector).forEach(el => el.remove()); }
    catch (_) { /* invalid selector has no effect */ }
  }
  if (includedNodes.size) {
    const keep = [...includedNodes].filter(el => el.isConnected);
    if (keep.length) for (const el of [...body.querySelectorAll('*')].reverse()) {
      // Retain each included element, its ancestors, and its descendants.
      if (!keep.some(node => node === el || node.contains(el) || el.contains(node))) el.remove();
    }
  }
  if (!body || !html || html.length < 200) return {ok: false, reason: 'empty document'};
  const visibleText = (body.textContent || '').replace(/\s+/g, ' ').trim();
  // Text a visitor could actually read: no scripts, styles, templates or noscript.
  const readableText = (() => {
    const copy = body.cloneNode(true);
    copy.querySelectorAll('script, style, noscript, template').forEach(n => n.remove());
    return (copy.textContent || '').replace(/\s+/g, ' ').trim();
  })();
  const imgs = [...body.querySelectorAll('img')];
  const sources = img => [img.getAttribute('src'), img.getAttribute('currentSrc'),
    img.getAttribute('data-src'), img.getAttribute('data-original')].filter(Boolean);
  // A tiny embedded SVG or GIF is a placeholder; a larger embedded SVG is a real
  // picture (the rendered capture embeds badges and logos this way).
  const validSrc = src => !/^(about:blank|javascript:|#)/i.test(src) &&
    (STRICT ? !/^data:image\/(svg\+xml|gif)/i.test(src) :
      (!/^data:image\/gif/i.test(src) &&
       !(/^data:image\/svg\+xml/i.test(src) && src.length < 400)));
  const usable = img => sources(img).some(validSrc);
  const MENU_AREAS = 'nav, header, footer, menu, [role="navigation"], [role="menu"], [role="menubar"], [role="banner"], [role="contentinfo"]';
  const missingImagesRaw = imgs.filter(img => !usable(img) && (STRICT || !img.closest(MENU_AREAS))).length;   // menu icons are not page content
  // A rendered (Dynamic) capture of a long page may leave the last few thumbnails
  // without an address because they only load when seen. A small gap (at most 3
  // and under 5% on a page with 20 or more pictures) is accepted; Standard stays strict.
  const smallImageGap = !(options && options.standard === true) && imgs.length >= 20 &&
    missingImagesRaw <= 3 && missingImagesRaw <= imgs.length * 0.05;
  const missingImages = smallImageGap ? 0 : missingImagesRaw;
  const repeated = [];
  const parents = new Set();
  for (const element of body.querySelectorAll('article, li, [class*="card"], [class*="item"]')) {
    if (element.parentElement) parents.add(element.parentElement);
  }
  for (const parent of parents) {
    // Site menus, headers and footers are not picture cards: a navigation list
    // where only some items have an icon must not make the page "incomplete".
    if (!STRICT && parent.closest('nav, header, footer, menu, [role="navigation"], [role="menu"], [role="menubar"], [role="banner"], [role="contentinfo"]')) continue;
    const children = [...parent.children];
    if (children.length < 3 || children.length > 2000) continue;
    const groups = new Map();
    for (const child of children) {
      const key = child.tagName + '|' + String(child.className || '').slice(0, 120);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(child);
    }
    for (const siblings of groups.values()) {
      if (siblings.length < 3) continue;
      const withImages = siblings.filter(el => [...el.querySelectorAll('img')].some(usable));
      if (withImages.length < 2) continue;
      const noCover = siblings.filter(el => ![...el.querySelectorAll('img')].some(usable) &&
        !!el.querySelector('a[href]'));
      if (noCover.length) repeated.push({total: siblings.length, missing: noCover.length});
    }
  }
  const missingCards = repeated.length ? Math.max(...repeated.map(x => x.missing)) : 0;

  // URS_STANDARD_DISPLAY_CHECK_V1 — Standard captures only.
  // A Standard snapshot is the page's plain HTML shown WITHOUT its scripts. A
  // gallery whose thumbnails are lazy-loaded (placeholder src + data-src), or
  // whose list is built by scripts after load, looks complete in the markup
  // but is blank when shown. Compare what the markup promises with what can
  // actually appear: images that will show, and tall areas that hold nothing.
  let lazyOnlyImages = 0;
  let blankAreaPx = 0;
  if (options && options.standard === true) {
    const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-srcset', 'data-lazy', 'data-url'];
    const srcCounts = new Map();
    for (const img of imgs) {
      const s = img.getAttribute('src');
      if (s) srcCounts.set(s, (srcCounts.get(s) || 0) + 1);
    }
    const placeholderSrc = src => !src ||
      /^data:image\/(svg\+xml|gif)/i.test(src) ||
      (/^data:/i.test(src) && src.length < 300) ||
      /(blank|placeholder|spacer|transparent|pixel|1x1|lazy|loading)[^\/]*\.(png|gif|jpe?g|svg|webp)(\?|$)/i.test(src) ||
      srcCounts.get(src) >= 4;   // the same picture on many cards is a placeholder
    lazyOnlyImages = imgs.filter(img =>
      LAZY_ATTRS.some(a => img.getAttribute(a)) &&
      placeholderSrc(img.getAttribute('src'))).length;
    const waiting = /load|spinner|skeleton/i;
    for (const el of body.querySelectorAll('[style]')) {
      const m = /(?:^|;)\s*(?:min-)?height\s*:\s*(\d+(?:\.\d+)?)px/i.exec(el.getAttribute('style') || '');
      const px = m ? Number(m[1]) : 0;
      if (px < 1200) continue;
      const innerImgs = [...el.querySelectorAll('img')];
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const realImgs = innerImgs.filter(i => usable(i) &&
        !waiting.test((i.id || '') + ' ' + (i.className || '') + ' ' + (i.getAttribute('src') || ''))).length;
      const hasLoader = !!el.querySelector('[id*="load" i], [class*="load" i], [src*="loader" i], [src*="loading" i], [src*="spinner" i]');
      // Only an area that shows a loading marker counts; a plain spacer does not.
      if (realImgs <= 2 && text.length < 200 && hasLoader) {
        blankAreaPx = Math.max(blankAreaPx, px);
      }
    }
  }
  // URS_STANDARD_STYLE_DEPENDENCE_V1 — Standard captures only.
  // The saved snapshot has the page's markup but not its stylesheets or scripts
  // doing their work. A picture-heavy page whose thumbnails get their size from
  // CSS (no width/height in the markup) shows up as a pile of full-size images
  // and bare links. Such a page needs the rendered capture, so escalate it.
  const LAZY_ANY = img => ['data-src', 'data-original', 'data-lazy-src', 'data-srcset', 'data-lazy', 'data-url'].some(a => img.getAttribute(a));
  let contentImages = 0;
  let unsizedImages = 0;
  let stylesheets = 0;
  let scriptDriven = false;
  let embeddedDataChars = 0;
  if (options && options.standard === true) {
    const px = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const inlineSized = el => /(?:^|;)\s*(?:max-)?(?:width|height)\s*:|aspect-ratio\s*:/i.test(el.getAttribute('style') || '');
    const smallHint = /(icon|avatar|logo|emoji|sprite|flag|badge|favicon|pixel|tracking|spacer)/i;
    // Pictures that are real page content, not icons, logos, avatars or spacers.
    const contentList = imgs.filter(img => {
      if (!usable(img) && !LAZY_ANY(img)) return false;
      const w = px(img.getAttribute('width')), h = px(img.getAttribute('height'));
      if ((w && w <= 64) || (h && h <= 64)) return false;     // small icon
      if (smallHint.test((img.className || '') + ' ' + (img.getAttribute('src') || '') + ' ' + (img.getAttribute('alt') || ''))) return false;
      return true;
    });
    contentImages = contentList.length;
    unsizedImages = contentList.filter(img => {
      const w = px(img.getAttribute('width')), h = px(img.getAttribute('height'));
      return !(w && h) && !inlineSized(img);
    }).length;
    stylesheets = doc.querySelectorAll('link[rel~="stylesheet"][href]').length;
    const noscriptText = [...doc.querySelectorAll('noscript')].map(n => n.textContent || '').join(' ');
    scriptDriven = /(enable|requires?|need).{0,40}javascript|javascript.{0,40}(disabled|required|enabled)/i.test(noscriptText) ||
      !!doc.querySelector('script[type="module"], script[src*="_next"], script[src*="/_nuxt/"], [data-reactroot], [ng-app], [ng-version], #__nuxt, #__layout, #__next, #app[data-v-app], [data-server-rendered], [data-n-head], [data-svelte-h], astro-island') ||
      /window\.__(NUXT|NEXT_DATA|INITIAL_STATE|APOLLO_STATE)__|__NUXT__\s*=|__NEXT_DATA__/.test(html);
    // Result cards shipped as <template> blocks with {TITLE}/{THUMB}/{{name}} slots
    // are filled in by scripts: the saved HTML holds the mould, not the results.
    const templateCards = [...doc.querySelectorAll('template')].filter(t => {
      const inner = t.innerHTML || '';
      return /<(img|article|li|a)\b/i.test(inner) &&
        /\{\{[^}]{1,30}\}\}|\{[A-Z][A-Z_]{1,24}\}|\$\{[a-zA-Z_.]{1,24}\}|%[A-Z_]{2,24}%/.test(inner);
    }).length;
    if (templateCards > 0) scriptDriven = true;
    // A page that ships its content as a large block of embedded data (an app
    // that scripts turn into the visible page, e.g. React / Next / Nuxt) shows
    // little of it without scripts, however much text its menus contain.
    embeddedDataChars = [...doc.querySelectorAll('script[type="application/json"]')]
      .reduce((sum, n) => sum + (n.textContent || '').length, 0);
  }
  const appDataFail = options && options.standard === true && scriptDriven && embeddedDataChars >= 8000;
  // Content that is in the markup but HIDDEN until a script shows it (React / Next
  // streaming pages send each block in <div hidden id="S:n"> and move it into
  // place with a script). A saved snapshot has no script, so those pictures stay
  // hidden and the page looks empty. Only pictures outside menus, headers and
  // footers count, and only when most of the page's pictures are hidden.
  let hiddenContentImages = 0;
  if (options && options.standard === true) {
    const pageImages = imgs.filter(img => !img.closest(MENU_AREAS));
    hiddenContentImages = pageImages.filter(img =>
      img.closest('[hidden], [style*="display:none"], [style*="display: none"]')).length;
    var hiddenContentFail = hiddenContentImages >= 6 && hiddenContentImages >= pageImages.length * 0.5;
  }
  const hiddenFail = options && options.standard === true && hiddenContentFail === true;
  const styleFail = unsizedImages >= 6 && (stylesheets >= 1 || scriptDriven);
  const usableImages = imgs.filter(usable).length;
  const lazyFail = lazyOnlyImages >= 6 ||
    (lazyOnlyImages >= 3 && lazyOnlyImages >= usableImages * 0.25);
  const blankFail = blankAreaPx >= 1200;
  const pageIsShell = readableText.length < 80 && imgs.filter(usable).length < 2;
  // URL-heavy search shells are not successful Standard captures merely because
  // they contain a navigation menu. Escalate uncertain JS-hydrated results.
  const renderRoot = !!body.querySelector('#__next, #__nuxt, #__layout, #app, #root');
  const emptyRoot = renderRoot && readableText.length < 150 && imgs.length < 2;
  const probablyHydrated = !!body.querySelector('script[src*="_next"], script[src*="/_nuxt/"], script[type="module"], [data-reactroot], #__nuxt');
  const shellWithNoCards = probablyHydrated && imgs.filter(usable).length === 0 &&
    (body.querySelectorAll('a[href]').length < 30 || readableText.length < 600);
  // URS_STANDARD_LISTING_NEEDS_CARDS_V1 — a search/browse/listing page is a page
  // of result cards. If its saved HTML holds fewer than 6 real content pictures
  // and little text, the cards are drawn by scripts (an app shell with only a
  // logo or banner in it) and Standard has not captured the page.
  const strictListingUrl = /\/(search|browse|gallery|posts?|results?)\b/i.test(pageUrl);
  const softListingUrl = /\/(explore|trending|videos?|tags?|genres?|categor(?:y|ies)|releases?|latest|popular|new|watch|list|series|episodes?)\b|[?&]_?(?:sft_)?(?:category|tag|genre|sort|order|orderby|page|paged)=/i.test(pageUrl);
  const listingNoImages = (imgs.filter(usable).length === 0 && strictListingUrl) ||
    (options && options.standard === true && contentImages < 6 &&
      ((strictListingUrl && (scriptDriven || readableText.length < 3000)) ||
       (softListingUrl && scriptDriven && readableText.length < 3000) ||
       // Any script-built page that is mostly empty once scripts are ignored.
       (scriptDriven && readableText.length < 1200)));
  // URS_STANDARD_NO_PICTURES_V2 — Standard captures only.
  // A results page whose cards are drawn by scripts has NO pictures in its saved
  // HTML, not even placeholders, so nothing looks "missing". If the page has a
  // page-number bar (1 2 3 4 ...) but no picture outside menus/headers/footers,
  // the cards were never captured: escalate to Dynamic.
  let noPictureListing = false;
  if (options && options.standard === true) {
    // Count real content thumbnails only (not icons, logos, avatars or menu/sidebar art).
    if (contentImages < 6) {
      const hasPager = !!body.querySelector('[class*="pagin" i], [class*="pager" i], [aria-label*="pagination" i]') ||
        [...body.querySelectorAll('ul, ol, div, nav, span')].some(el => {
          const nums = [...el.children].map(c => (c.textContent || '').trim()).filter(t => /^\d{1,4}$/.test(t));
          return nums.length >= 3 && new Set(nums).size >= 3;
        });
      noPictureListing = hasPager;
    }
  }
  // URS_REMOTE_BACKGROUND_THUMBS_V1 (rendered captures): thumbnails drawn as CSS
  // backgrounds must be embedded in the snapshot; left as remote addresses they
  // show only the site's loading spinner in the viewer.
  let remoteBackgrounds = 0;
  let backgroundThumbs = 0;
  if (!STRICT) {
    for (const el of body.querySelectorAll('[style*="url("]')) {
      if (el.closest(MENU_AREAS)) continue;
      const m = /background(?:-image)?\s*:[^;]*url\(\s*['"]?([^'")]+)/i.exec(el.getAttribute('style') || '');
      if (!m) continue;
      const src = m[1].replace(/&quot;/g, '').trim();
      if (/^data:image\/gif/i.test(src) || (/^data:/i.test(src) && src.length < 400)) continue;
      backgroundThumbs++;
      if (!/^data:/i.test(src)) remoteBackgrounds++;
    }
  }
  const backgroundFail = remoteBackgrounds >= 3 && remoteBackgrounds > backgroundThumbs * 0.3;
  const ok = !pageIsShell && !emptyRoot && !shellWithNoCards && !listingNoImages && !backgroundFail &&
    missingImages === 0 && missingCards === 0 && !lazyFail && !blankFail && !styleFail && !appDataFail && !hiddenFail && !noPictureListing;
  const reason = ok ? 'complete' :
    backgroundFail ? `${remoteBackgrounds} of ${backgroundThumbs} background thumbnails could not be saved into the snapshot` :
    lazyFail ? 'thumbnails are lazy-loaded and not in the saved HTML' :
    blankFail ? 'tall empty area waiting for scripts to fill it' :
    noPictureListing ? 'page has page numbers but no pictures in the saved HTML (cards are drawn by scripts; needs a rendered capture)' :
    hiddenFail ? 'page content is hidden until scripts show it (needs a rendered capture)' :
    appDataFail ? 'page content is drawn by scripts from embedded data (needs a rendered capture)' :
    listingNoImages ? 'listing page has no result thumbnails in the saved HTML (filled in by scripts)' :
    styleFail ? 'page needs its CSS/JavaScript to display (thumbnails are unsized in the saved HTML)' :
    'missing content or images';
  return {ok, reason,
    images: imgs.length, readableTextLength: readableText.length, contentImages, unsizedImages, stylesheets, scriptDriven, embeddedDataChars, hiddenContentImages, missingImages, missingCards, repeatedGroups: repeated.length,
    textLength: visibleText.length, lazyOnlyImages, blankAreaPx, remoteBackgrounds, backgroundThumbs};
}

// URS_AUTOMATIC_FULL_TIER_BUDGETS_V1
// An early failed verdict must not skip the time reserved for its tier.
// A successful verdict always stops immediately. Do not touch manual modes.

/**
 * Count the real pictures a capture holds (ones that will actually show: a
 * real address or a sizeable embedded image, not a placeholder or lazy stub),
 * ignoring menus/headers/footers and the parts the user excluded, plus the
 * amount of readable text.
 */
export function countCapturedImages(html, monitorParts = []) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const body = doc.body;
  if (!body) return {images: 0, text: 0};
  const parts = Array.isArray(monitorParts) ? monitorParts : [];
  const sel = p => p && typeof p.selector === 'string' && !p.selector.startsWith(':usr') && !p.selector.startsWith(':urs');
  for (const p of parts.filter(p => sel(p) && (!p.kind || p.kind === 'exclude'))) {
    try { doc.querySelectorAll(p.selector).forEach(el => el.remove()); } catch (_) {}
  }
  const include = [];
  for (const p of parts.filter(p => sel(p) && p.kind === 'include')) {
    try { include.push(...doc.querySelectorAll(p.selector)); } catch (_) {}
  }
  const inScope = el => !include.length || include.some(n => n === el || n.contains(el));
  const MENU = 'nav, header, footer, menu, [role="navigation"], [role="menu"], [role="menubar"], [role="banner"], [role="contentinfo"]';
  const placeholder = src => !src || /^(about:blank|javascript:|#)/i.test(src) ||
    /^data:image\/gif/i.test(src) || (/^data:/i.test(src) && src.length < 400) ||
    /(blank|placeholder|spacer|transparent|pixel|1x1|lazy|loading)[^\/]*\.(png|gif|jpe?g|svg|webp)(\?|$)/i.test(src);
  let images = 0;
  for (const img of body.querySelectorAll('img')) {
    if (img.closest(MENU) || !inScope(img)) continue;
    const w = parseInt(img.getAttribute('width') || '0', 10);
    const h = parseInt(img.getAttribute('height') || '0', 10);
    if ((w && w < 40) || (h && h < 40)) continue;   // icons
    if (!placeholder(img.getAttribute('src'))) images++;
  }
  // Thumbnails drawn as CSS backgrounds (<div style="background-image:url(...)">).
  for (const el of body.querySelectorAll('[style*="url("]')) {
    if (el.closest(MENU) || !inScope(el)) continue;
    const m = /background(?:-image)?\s*:[^;]*url\(\s*['"]?([^'")]+)/i.exec(el.getAttribute('style') || '');
    if (m && !placeholder(m[1].replace(/&quot;/g, '').trim())) images++;
  }
  const copy = body.cloneNode(true);
  copy.querySelectorAll('script, style, noscript, template').forEach(n => n.remove());
  const text = (copy.textContent || '').replace(/\s+/g, ' ').trim().length;
  return {images, text};
}

export async function runAutomaticScan(page, processHtml, getStandardHtml, assertValid) {
  let chosen = null;
  let html = null;
  const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
  const evidence = [];
  const check = (candidate, label) => {
    assertValid(candidate);
    const report = inspectAutomaticCapture(candidate, page.url, {standard: label === 'Standard', monitorParts: page.excludedParts});
    evidence.push(`${label}: ${report.ok ? 'PASS' : 'FAIL'} (${report.reason}; images=${report.images}, contentImages=${report.contentImages}, text=${report.readableTextLength}, scriptDriven=${report.scriptDriven}, html=${String(candidate).length})`);
    log(`AUTOMATIC ${label} completeness: ${JSON.stringify(report)}`);
    if (!report.ok) {
      const error = new Error(`${label}: ${report.reason} (missing images=${report.missingImages}, missing cards=${report.missingCards})`);
      // These verdicts describe how the page is built (lazy thumbnails, scripts
      // fill the list, needs CSS/JS ...). Fetching the same HTML again cannot
      // change them, so Standard does not retry; only partial/empty responses are retried.
      error.structural = !['missing content or images', 'empty document'].includes(report.reason);
      throw error;
    }
    return candidate;
  };
  const bounded = async (promise, deadline, label) => {
    const remaining = Math.max(1, deadline - Date.now());
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(label + ' deadline reached')), remaining);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  // URS_REMEMBERED_MODE_V1: once Automatic has settled on a mode for this link,
  // later scans START with it instead of repeating the whole check. A link that
  // needed Popup goes straight to Popup; one that needed Dynamic starts at
  // Dynamic (and moves to Popup if that fails). Standard is always tried first
  // for a link that settled on Standard, as before. Resetting the link
  // ("check again", a changed address or choosing Automatic again) clears
  // scanModeDetected and so starts the full check over.
  // URS_TRANSLATED_FORCES_POPUP_V1: only the visible Popup window can be translated by
  // the browser. A link with "translated page" ticked must therefore always use Popup;
  // Standard and Dynamic would save the untranslated page.
  const remembered = page.translatedPage === true ? 'popup' :
    (page.scanModeDetected === true &&
    ['standard', 'dynamic', 'popup'].includes(page.scanMode) ? page.scanMode : null);
  if (remembered) log(`AUTOMATIC remembered mode: ${remembered}; starting there` +
    (remembered === 'standard' ? '' : ` (Standard${remembered === 'popup' ? ' and Dynamic' : ''} skipped)`));

  // URS_THREE_WAY_DETECTION_V1: a link whose mode is not known yet is captured
  // with all three methods. Popup (a real visible window) is the reference: the
  // cheapest method that captured as many real pictures (and about as much text)
  // as Popup is the one this link needs, and it is remembered for later scans.
  if (!remembered) {
    const captures = {};
    const errors = {};
    const take = async (label, run) => {
      const started = Date.now();
      try {
        const candidate = assertValid(await run());
        if (!candidate || String(candidate).length < 200) throw new Error('empty content');
        captures[label] = {html: candidate, ...countCapturedImages(candidate, page.excludedParts)};
        // Plain HTML is shown WITHOUT the site's scripts: picture tags with real
        // addresses are not enough if the page hides or lays them out only with
        // scripts. Standard must also pass the display check to be usable.
        if (label === 'standard') {
          const report = inspectAutomaticCapture(candidate, page.url, {standard: true, monitorParts: page.excludedParts});
          captures[label].displays = report.ok;
          captures[label].why = report.ok ? '' : report.reason;
        } else {
          captures[label].displays = true;
        }
        log(`AUTOMATIC detect ${label}: ${captures[label].images} pictures, text=${captures[label].text}` +
          `${captures[label].displays ? '' : `, will not display without scripts (${captures[label].why})`}, ${Date.now() - started}ms`);
      } catch (err) {
        if (err && err.outageReason && label === 'standard') throw err;
        errors[label] = String(err).slice(0, 160);
        log(`AUTOMATIC detect ${label} failed: ${errors[label]}`);
      }
    };
    log(`AUTOMATIC detect: capturing ${page.title} with Standard, Dynamic and Popup`);
    await take('standard', () => bounded(getStandardHtml(), Date.now() + 10000, 'Standard'));
    const dynamicBudgetMs = await getDynamicScanBudgetMs();
    await take('dynamic', () => bounded(
      fetchRenderedHtml(page.url, {automatic: true, maxTotalMs: dynamicBudgetMs, monitorParts: page.excludedParts}),
      Date.now() + dynamicBudgetMs, 'Dynamic'));
    await take('popup', () => fetchPopupRenderedHtml(page.url, {translated: false}));

    const order = ['standard', 'dynamic', 'popup'];
    const got = order.filter(m => captures[m]);
    if (!got.length) {
      const err = new Error(`Popup returned empty content: no capture method worked (${order.map(m => `${m}: ${errors[m] || 'no result'}`).join('; ')})`);
      throw err;
    }
    // The reference is Popup when it worked, otherwise the best capture we have.
    const best = captures.popup ||
      got.map(m => captures[m]).sort((a, b) => b.images - a.images || b.text - a.text)[0];
    const enough = c => c.images >= best.images - Math.max(1, Math.floor(best.images * 0.05)) &&
      (best.images === 0 ? c.text >= best.text * 0.7 : c.text >= best.text * 0.5);
    chosen = order.find(m => captures[m] && captures[m].displays &&
      (captures[m] === best || enough(captures[m]))) ||
      order.slice().reverse().find(m => captures[m] && captures[m].displays) || got[got.length - 1];
    html = captures[chosen].html;
    for (const m of order) {
      evidence.push(captures[m] ?
        `${m}: ${captures[m].images} pictures, text=${captures[m].text}` +
          `${captures[m].displays ? '' : ` (not usable: ${captures[m].why})`}${m === chosen ? ' CHOSEN' : ''}` :
        `${m}: failed (${errors[m]})`);
    }
    log(`AUTOMATIC detect result: ${chosen} (${evidence.join(' | ')})`);
  }
  // Phase 1: Standard has up to 10 seconds. Retry invalid/partial HTTP
  // responses as the content can change while the site hydrates or recovers.
  const standardStart = Date.now();
  const standardEnd = standardStart + 10000;
  if (remembered === 'standard' && !chosen) log(`AUTOMATIC 1/3 Standard: 10s maximum, starting ${page.title}`);
  let lastStandardError = '';
  for (let attempt = 1; attempt <= 3 && !chosen && remembered === 'standard'; attempt++) {
    if (Date.now() >= standardEnd) break;
    try {
      const candidate = await bounded(getStandardHtml(), standardEnd, 'Standard');
      html = check(candidate, 'Standard');
      chosen = 'standard';
      log(`AUTOMATIC Standard PASS on attempt ${attempt}, elapsed=${Date.now() - standardStart}ms; stopping`);
    } catch (err) {
      if (err && err.outageReason) throw err;
      lastStandardError = String(err);
      if (err && err.structural === true) {
        log(`AUTOMATIC Standard attempt ${attempt} rejected: ${lastStandardError}`);
        break;
      }
      log(`AUTOMATIC Standard attempt ${attempt} rejected: ${lastStandardError}`);
      if (!chosen && attempt < 3) {
        const target = standardStart + (attempt === 1 ? 3500 : 7000);
        await wait(Math.min(Math.max(0, target - Date.now()), Math.max(0, standardEnd - Date.now())));
      }
    }
  }
  if (!chosen && remembered === 'standard') {
    log(`AUTOMATIC Standard FAIL after ${Date.now() - standardStart}ms; proceeding to Dynamic. Reason: ${lastStandardError}`);
  }
  // Phase 2: Dynamic has its OWN 15 seconds, after Standard finishes.
  // Its three sweeps are run by fetchRenderedHtml; an early failure must
  // not immediately launch Popup because that short-circuits the tier.
  if (!chosen && remembered !== 'popup') {
    const dynamicStart = Date.now();
    const dynamicBudgetMs = await getDynamicScanBudgetMs();
    const dynamicEnd = dynamicStart + dynamicBudgetMs;
    log(`AUTOMATIC 2/3 Dynamic: independent ${dynamicBudgetMs}ms budget; human row-aware scroll`);
    try {
      const candidate = await bounded(
        fetchRenderedHtml(page.url, {automatic: true, maxTotalMs: dynamicBudgetMs, monitorParts: page.excludedParts}),
        dynamicEnd, 'Dynamic');
      html = check(candidate, 'Dynamic');
      chosen = 'dynamic';
      log(`AUTOMATIC Dynamic PASS after ${Date.now() - dynamicStart}ms; Popup skipped`);
    } catch (err) {
      if (err && err.outageReason) throw err;
      log(`AUTOMATIC Dynamic rejected: ${String(err)}`);
      if (!evidence.length || !evidence[evidence.length - 1].startsWith('Dynamic'))
        evidence.push(`Dynamic: ERROR (${String(err).slice(0, 200)})`);
      // URS_NO_IDLE_WAIT_V1: a failed Dynamic verdict moves straight on to Popup.
      log(`AUTOMATIC Dynamic FAIL after ${Date.now() - dynamicStart}ms; proceeding to Popup`);
    }
  }
  if (!chosen) {
    // URS_POPUP_REASON_LOG_V1: say why Popup is used; Standard and Dynamic did not
    // run at all when Popup was remembered or the page is translated.
    const popupWhy = remembered === 'popup'
      ? (page.translatedPage === true
        ? 'translated page - translation needs the visible Popup window (Standard and Dynamic not run)'
        : 'Popup remembered for this link (Standard and Dynamic not run)')
      : remembered === 'dynamic'
        ? 'remembered Dynamic did not pass (Standard not run)'
        : 'Standard and Dynamic did not pass';
    log(`AUTOMATIC 3/3 Popup/Pop-under: ${popupWhy}`);
    try {
      html = assertValid(await fetchPopupRenderedHtml(page.url, {
        translated: page.translatedPage === true
      }));
    } catch (err) {
      // Say what the earlier tiers found, so a failed Automatic scan explains
      // itself in the error details.
      if (err && typeof err === 'object' && evidence.length)
        err.automaticEvidence = evidence.join(' | ');
      throw err;
    }
    if (!html || html.length < 200) throw new Error('Popup returned empty content');
    chosen = 'popup';
  }
  page.lastScanMode = chosen;
  const result = await processHtml(page, html);
  const saved = await Page.load(page.id);
  if (saved && saved.scanModeAuto === true && saved.scanModeLocked !== true) {
    saved.scanMode = chosen;
    saved.scanModeDetected = true;
    saved.standardModeVerified = chosen === 'standard';
    saved.dynamicModeVerified = chosen === 'dynamic';
    saved.lastScanMode = chosen;
    saved.lastScanNote = (saved.lastScanNote || '') +
      ` Automatic: ${chosen === 'popup' ? 'Popup/Pop-under' :
      chosen === 'dynamic' ? 'Dynamic' : 'Standard'}. [v138 evidence] ${evidence.join(' | ')}${lastStandardError ? ' | Standard error: ' + lastStandardError : ''}`;
    await saved.save();
  }
  log(`AUTOMATIC COMPLETE: ${chosen}; later tiers skipped`);
  return result;
}
