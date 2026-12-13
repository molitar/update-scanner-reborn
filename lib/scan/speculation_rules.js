/**
 * Remove Speculation Rules API metadata from the page comparison/viewer.
 * Browsers use <script type="speculationrules"> to instruct prefetching;
 * this is not visible page content. Older snapshots may also have the JSON
 * serialized as a bare text node after an HTML reconstruction.
 * Never erase generic JSON or regular script/CSS from the captured page.
 */
export function stripSpeculationRules(html) {
  if (!html || !/speculationrules|["']prefetch["']\s*:/i.test(html)) return html || '';

  // Remove complete script blocks BEFORE DOMParser can move or expose their
  // payload. Handle attribute ordering/quotes/case without touching scripts
  // of unrelated types.
  let clean = html.replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi,
    (block, attrs) => /\btype\s*=\s*(?:["']\s*(?:application\/)?speculationrules\s*["']|(?:application\/)?speculationrules(?=\s|$))/i.test(attrs) ? '' : block);

  // Earlier saved pages can contain the JSON as a bare body text node, with
  // no enclosing <script>. Remove ONLY a complete, recognizable prefetch
  // instruction, never product data or arbitrary JSON visible on the site.
  if (!/["']prefetch["']\s*:/.test(clean)) return clean;
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  let changed = false;
  const walk = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_TEXT);
  const matches = [];
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const value = (node.nodeValue || '').trim();
    if (!/^\{\s*"prefetch"\s*:/.test(value)) continue;
    if (node.parentElement && /^(SCRIPT|STYLE|TEXTAREA|PRE|CODE)$/.test(node.parentElement.tagName)) continue;
    try {
      const obj = JSON.parse(value);
      if (obj && Array.isArray(obj.prefetch) && obj.prefetch.some(rule =>
        rule && typeof rule === 'object' && ('where' in rule || 'eagerness' in rule))) {
        matches.push(node);
      }
    } catch (_) { /* not an isolated prefetch JSON text node */ }
  }
  for (const node of matches) { node.remove(); changed = true; }
  return changed ? doc.documentElement.outerHTML : clean;
}


/**
 * Eliminate only genuinely empty text/plain data-URL image elements.
 * Preserve images with alternate lazy-loading sources, srcset or picture
 * sources, including historical snapshots that the user reopens.
 * This is display/comparison cleanup; it does not change the live scan.
 */
export function stripEmptyImagePlaceholders(html) {
  if (!html || !html.includes('data:text/plain;base64,')) return html || '';
  const imgTag = /<img\b[^>]*>/gi;
  const emptySrc = /(?:^|\s)src\s*=\s*(?:"data:text\/plain;base64,"|'data:text\/plain;base64,'|data:text\/plain;base64,(?=[\s>]))/i;
  const alternate = /(?:^|\s)(?:srcset|data-src|data-srcset|data-original|data-lazy-src|data-lazy|data-actual-src|data-updatescan-resolved-src)\s*=/i;
  return html.replace(imgTag, tag => emptySrc.test(tag) && !alternate.test(tag) ? '' : tag);
}
