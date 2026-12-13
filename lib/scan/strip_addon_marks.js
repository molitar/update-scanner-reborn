// URS_STRIP_ADDON_MARKS_V1
// Other add-ons of the user draw marks into pages (Host Imagus Bridge: verified
// "minus" badges, format pills, status toasts). A rendered capture saves the
// page as it is, marks included, so a mark appearing or disappearing would be
// reported as a change of the website. Remove them from every capture.
const MARK_SELECTOR = [
  '[data-hib-video-stage]', '[data-hib-passive]', '[data-hib-format-mark]',
  '[id^="hib-"]', '[class^="hib-"]', '[class^="hibRc"]', '[class^="hibV"]',
  '[class="hibSiteQuality"]', '[class="hib-q"]',
].join(', ');
const QUICK_TEST = /data-hib-|id="hib-|class="hib/;

/**
 * @param {string} html - Captured page.
 * @returns {string} The page without add-on marks (unchanged if it has none).
 */
export function stripAddonMarks(html) {
  if (typeof html !== 'string' || !QUICK_TEST.test(html)) return html;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const marks = doc.querySelectorAll(MARK_SELECTOR);
    if (!marks.length) return html;
    marks.forEach(el => el.remove());
    const doctype = (html.match(/^\s*<!doctype[^>]*>/i) || [''])[0];
    return doctype + doc.documentElement.outerHTML;
  } catch (e) {
    return html;
  }
}
