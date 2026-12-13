/**
 * Preserve icon fonts in scriptless snapshots. A stylesheet originally loaded
 * from /assets/icons.css resolves relative font URLs against that CSS file,
 * not against the captured page's <base>. Snapshot inline styles lose that base.
 * Only @font-face URLs are rewritten; regular page styling is untouched.
 */
export async function preserveSnapshotIconFonts(html, pageUrl) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const fontCache = new Map();
  let embedded = 0;
  let resolved = 0;
  const fetchFont = async (url) => {
    if (fontCache.has(url)) return fontCache.get(url);
    let result = url;
    try {
      const response = await fetch(url);
      const size = Number(response.headers.get('content-length')) || 0;
      if (response.ok && size <= 1200000) {
        const blob = await response.blob();
        if (blob.size > 0 && blob.size <= 1200000) {
          const mime = /\.woff2?(?:[?#]|$)/i.test(url) ?
            (/\.woff2(?:[?#]|$)/i.test(url) ? 'font/woff2' : 'font/woff') :
            /\.ttf(?:[?#]|$)/i.test(url) ? 'font/ttf' :
            /\.otf(?:[?#]|$)/i.test(url) ? 'font/otf' : blob.type;
          if (/^(font\/|application\/(?:font-|x-font-|octet-stream))/.test(mime || '')) {
            result = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(new Blob([blob], {type: mime}));
            });
            embedded++;
          }
        }
      }
    } catch (_) { /* Keep the resolved URL if a provider blocks font fetch. */ }
    fontCache.set(url, result);
    return result;
  };
  for (const style of doc.querySelectorAll('style')) {
    const source = style.getAttribute('data-updatescan-inline-stylesheet');
    let cssBase = pageUrl;
    if (source) {
      try { cssBase = new URL(source, pageUrl).href; } catch (_) {}
    }
    const css = style.textContent || '';
    const blocks = [...css.matchAll(/@font-face\s*\{[^}]*\}/gi)];
    if (!blocks.length) continue;
    let rewritten = css;
    for (const block of blocks) {
      let part = block[0];
      const urls = [...part.matchAll(/url\(\s*(['"]?)([^'"\)]+)\1\s*\)/gi)];
      for (const match of urls) {
        const raw = match[2].trim();
        if (/^(data:|blob:|#)/i.test(raw)) continue;
        let absolute;
        try { absolute = new URL(raw, cssBase).href; } catch (_) { continue; }
        if (!/^https?:/i.test(absolute)) continue;
        const finalUrl = fontCache.size < 18 || fontCache.has(absolute) ?
          await fetchFont(absolute) : absolute;
        part = part.replace(match[0], `url("${finalUrl}")`);
        resolved++;
      }
      rewritten = rewritten.replace(block[0], part);
    }
    if (rewritten !== css) style.textContent = rewritten;
  }
  if (resolved) {
    console.log(`USR1 snapshot fonts: resolved=${resolved} embedded=${embedded}`);
    // DOMParser serialisation omits the doctype. Losing <!doctype html>
    // switches saved snapshots to quirks mode and can destroy page layout.
    // Preserve the original document type when returning rewritten HTML.
    const doctype = html.match(/^\s*(<!doctype[^>]*>)/i);
    return (doctype ? doctype[1] + '\n' : '') + doc.documentElement.outerHTML;
  }
  return html;
}
