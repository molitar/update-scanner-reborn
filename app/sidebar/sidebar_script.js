import {Sidebar} from '/lib/sidebar/sidebar.js';

(function() {
  const sidebar = new Sidebar();
  document.addEventListener('DOMContentLoaded', () => sidebar.init());
  // URS_SIDEBAR_TITLE_REFRESH: Firefox's sidebar header can keep the PREVIOUS
  // sidebar's name (e.g. "Bitwarden") over this panel. Setting the same title again
  // changes nothing, so this window's title is set to a different value first and then
  // back: a real change, which makes the header redraw with "Update Scanner".
  (async () => {
    try {
      const win = await browser.windows.getCurrent();
      await browser.sidebarAction.setTitle({title: 'Update Scanner ', windowId: win.id});
      await browser.sidebarAction.setTitle({title: 'Update Scanner', windowId: win.id});
    } catch (e) {}
  })();
})();
