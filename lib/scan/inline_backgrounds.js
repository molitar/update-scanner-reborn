import {log} from '/lib/util/log.js';

// URS_INLINE_STYLE_BACKGROUNDS_V1
// Many galleries draw thumbnails as CSS backgrounds
// (<div style="background-image:url(...)">), not <img>. The snapshot is shown
// later in a sandbox, without the site's cookies or referrer, so those remote
// backgrounds often never load and the site's loading spinner shows instead.
// Embed them in the snapshot like <img> pictures.

const URL_IN_STYLE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const MAX_BYTES = 8000000;

const toDataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/**
 * @param {string} html - Captured page.
 * @param {string} pageUrl - Address of the page (for relative URLs).
 * @param {?number} tabId - Scan tab, still open, used when the extension
 * cannot fetch a picture itself.
 * @returns {Promise<string>} The page with style backgrounds embedded.
 */
export async function inlineStyleBackgrounds(html, pageUrl, tabId = null) {
  if (typeof html !== 'string' || !/background[^;"']*url\(/i.test(html)) return html;
  let doc;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch (e) {
    return html;
  }
  const elements = [...doc.querySelectorAll('[style*="url("]')];
  const wanted = new Map();   // absolute url -> dataUrl|null
  for (const el of elements) {
    const style = el.getAttribute('style') || '';
    for (const m of style.matchAll(URL_IN_STYLE)) {
      const raw = m[2].trim().replace(/&quot;/g, '');
      if (!raw || /^(data:|blob:|#)/i.test(raw)) continue;
      try { wanted.set(new URL(raw, pageUrl).href, null); } catch (e) {}
    }
  }
  if (!wanted.size) return html;
  const urls = [...wanted.keys()].slice(0, 400);

  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        const response = await fetch(url, {credentials: 'include', cache: 'force-cache', signal: AbortSignal.timeout(20000)});
        if (!response.ok) continue;
        const blob = await response.blob();
        if (blob.size > 0 && blob.size < MAX_BYTES && /^image\//.test(blob.type))
          wanted.set(url, await toDataUrl(blob));
      } catch (e) {}
    }
  };
  await Promise.all(Array.from({length: Math.min(8, urls.length)}, worker));

  // Fetch what the extension could not, from inside the page (its cookies and referrer).
  const missing = urls.filter(u => !wanted.get(u));
  if (missing.length && tabId != null) {
    try {
      const [got] = await browser.tabs.executeScript(tabId, {
        code: '(' + async function(list, maxBytes) {
          const out = {};
          const read = blob => new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(r.error);
            r.readAsDataURL(blob);
          });
          for (const url of list) {
            try {
              const res = await fetch(url, {credentials: 'include', cache: 'force-cache', signal: AbortSignal.timeout(20000)});
              if (!res.ok) continue;
              const blob = await res.blob();
              if (blob.size > 0 && blob.size < maxBytes && /^image\//.test(blob.type)) out[url] = await read(blob);
            } catch (e) {}
          }
          return out;
        } + ')(' + JSON.stringify(missing) + ',' + MAX_BYTES + ')',
      });
      for (const [url, data] of Object.entries(got || {})) wanted.set(url, data);
    } catch (e) {}
  }

  let embedded = 0;
  for (const el of elements) {
    const style = el.getAttribute('style') || '';
    const replaced = style.replace(URL_IN_STYLE, (all, quote, raw) => {
      let abs;
      try { abs = new URL(raw.trim().replace(/&quot;/g, ''), pageUrl).href; } catch (e) { return all; }
      const data = wanted.get(abs);
      if (!data) return all;
      embedded++;
      return `url("${data}")`;
    });
    if (replaced !== style) el.setAttribute('style', replaced);
  }
  log(`Snapshot style backgrounds embedded: ${embedded} (of ${urls.length} unique; ${urls.filter(u => !wanted.get(u)).length} could not be fetched)`);
  if (!embedded) return html;
  const doctype = (html.match(/^\s*<!doctype[^>]*>/i) || [''])[0];
  return doctype + doc.documentElement.outerHTML;
}
