// UPDATESCAN_SITE_STORAGE_REPORT_V1
//
// Static content script (see manifest.json) that runs on every page and
// reports that page's localStorage back to the background script, which
// only keeps it if the host is actually being watched (see
// cookie_keeper.js). This is how the Keep-site-state feature learns what a
// site stores in localStorage (e.g. an age-gate's "already confirmed" flag)
// without needing to guess key names in advance.
(() => {
  try {
    const host = location.hostname.replace(/^www\./, '');
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      data[key] = localStorage.getItem(key);
    }
    if (Object.keys(data).length) {
      browser.runtime.sendMessage({
        type: 'usr-site-storage-report',
        host,
        data,
      }).catch(() => {});
    }
  } catch (e) {
    // Cross-origin/sandboxed frame or localStorage disabled - nothing to report.
  }
})();
