import {GLOBAL_KEY, creationDefaults, loadGlobalDefaults, applySettingsToPages} from '/lib/page/bulk_settings.js';
import {stripAddonMarks} from '/lib/scan/strip_addon_marks.js';
import * as view from './main_view.js';
import * as dialog from './dialog_view.js';
import {getMainDiffUrl, paramEnum, actionEnum} from './main_url.js';
import {openDebugInfo} from '/lib/debug_info/debug_info_url.js';
import {PageStore} from '/lib/page/page_store.js';
import {Page} from '/lib/page/page.js';
import {PageFolder} from '/lib/page/page_folder.js';
import {diffWithSummary, diffAllChanged} from '/lib/diff/diff.js';
import {setChangeNavText} from './change_nav.js';
import {ContentData, getChangeSize} from '/lib/scan/scan_content.js';
import {matchHtmlWithSelector} from '/lib/scan/selector_matcher.js';
import {describeChange, describeBlocks} from '/lib/page/thresholds.js';
import {normaliseParts, removeForView} from '/lib/scan/excluded_parts.js';
import {startPicker} from './exclude_picker.js';
import {readStamp, compareCaptures} from '/lib/scan/scan_environment.js';
import {log} from '/lib/util/log.js';

// Allow function mocking
export const __ = {
  diffWithSummary: (...args) => diffWithSummary(...args),
  diffAllChanged: (...args) => diffAllChanged(...args),
  viewDiff: (...args) => view.viewDiff(...args),
  log: (...args) => log(...args),
};

/**
 * Class representing the main Update Scanner content page.
 */
export class Main {
  /**
   * @property {PageStore} pageStore - Object used for saving and loading data
   * from storage.
   * @property {Page} currentPage - Currently selected page.
   * @property {view.ViewTypes} viewType - Currently selected view type.
   */
  constructor() {
    this.pageStore = null;
    this.currentPage = null;
    this.viewType = view.ViewTypes.DIFF;
    // Measured size of a page's change, by page + scan times + settings, so
    // switching views doesn't measure it again.
    this._changeSummaries = new Map();
    this._measurements = new Map();
    // What the diff highlighted, as hover text, by page and pair of scans.
    this._diffNotes = new Map();
  }

  /**
   * Initialise the main page's content iframe.
   */
  async init() {
    this.pageStore = await PageStore.load();

    view.init();
    view.bindMenu({
      settingsHandler: this._handleMenuSettings.bind(this),
      debugHandler: this._handleMenuDebug.bind(this),
    });
    view.bindViewDropdownChange(this._handleViewDropdownChange.bind(this));

    dialog.init();
    document.querySelector('#ignore-parts-button')
      .addEventListener('click', () => this._startIgnorePicker());
    document.querySelector('#hide-floating-button')
      .addEventListener('click', () => view.toggleFloatingItems());
    this._bindLiveMatch();

    this._handleUrlParams(window.location.search);
  }

  /**
   * Parse and handle URL query parameters.
   *
   * @param {string} searchString - Query portion of the URL, starting with the
   * '?' character.
   */
  _handleUrlParams(searchString) {
    const params = new URLSearchParams(searchString);
    switch (this._getUrlParam(params, paramEnum.ACTION)) {
      case actionEnum.NEW_PAGE: {
        this._createNewPage(
          this._getUrlParam(params, paramEnum.TITLE),
          this._getUrlParam(params, paramEnum.URL),
          this._getUrlParam(params, paramEnum.PARENT_ID),
          parseInt(this._getUrlParam(params, paramEnum.INSERT_AFTER_INDEX)),
        );
        break;
      }
      case actionEnum.NEW_PAGE_FOLDER: {
        this._createNewPageFolder(
          this._getUrlParam(params, paramEnum.TITLE),
          this._getUrlParam(params, paramEnum.PARENT_ID),
          parseInt(this._getUrlParam(params, paramEnum.INSERT_AFTER_INDEX)),
        );
        break;
      }
      case actionEnum.SHOW_DIFF: {
        this._showDiff(
          this.pageStore.getItem(this._getUrlParam(params, paramEnum.ID)),
        );
        break;
      }
      case 'global_settings': {
        this._showGlobalSettings().catch(console.error);
        break;
      }
      case actionEnum.SHOW_SETTINGS: {
        const item = this.pageStore.getItem(
          this._getUrlParam(params, paramEnum.ID),
        );
        if (item instanceof Page) {
          this._showPageSettings(item, true);
        } else {
          this._showPageFolderSettings(item);
        }
        break;
      }
    }
  }

  /**
   * Returns a  value from the URL parameters, or undefined if the specified
   * key doesn't exist. This is useful because URLSearchParams.get() returns
   * null if the key doesn't exist.
   *
   * @param {URLSearchParams} params - URLSearchParams object to use.
   * @param {string} key - Parameter key to use.
   *
   * @returns {string} Value associated with the given key, or undefined if it
   * doesn't exist.
   */
  _getUrlParam(params, key) {
    if (params.has(key)) {
      return params.get(key);
    }
    return undefined;
  }

  /**
   * _Show the Dialog to create a new Page.
   *
   * @param {string} title - Default title field.
   * @param {string} url - Default url field.
   * @param {string} parentId - Parent folder of the new Page.
   * @param {integer} insertAfterIndex - Add the page after this item in the
   * parent folder. If negative, the Page will be added to the end of the parent
   * folder.
   */
  async _createNewPage(
    title,
    url = '',
    parentId = PageStore.ROOT_ID,
    insertAfterIndex = -1,
  ) {
    if (url.startsWith('about') || url.startsWith('moz-extension')) {
      title = undefined;
      url = undefined;
    }

    const temporaryPage = new Page(-1, {
      ...await creationDefaults(this.pageStore, parentId),
      title: title, url: url,
    });
    const newSettings = await dialog.openPageDialog(temporaryPage);

    if (newSettings == null) {
      document.location.replace('about:blank');
    } else {
      this.currentPage = await this.pageStore.createPage(
        parentId,
        insertAfterIndex,
      );
      this._updateCurrentPage(newSettings);
      // @TODO: Scan it immediately
    }
  }

  /**
   * _Show the Dialog to create a new PageFolder.
   *
   * @param {string} title - Default title field.
   * @param {string} parentId - Parent folder of the new PageFolder.
   * @param {integer} insertAfterIndex - Add the PageFolder after this item in
   * the parent folder. If negative, the PageFolder will be added to the end of
   * the parent folder.
   */
  async _createNewPageFolder(
    title,
    parentId = PageStore.ROOT_ID,
    insertAfterIndex = -1,
  ) {
    const temporaryPageFolder = new PageFolder(-1, {title: title});
    const newSettings = await dialog.openPageFolderDialog(
      temporaryPageFolder, await creationDefaults(this.pageStore, parentId));
    if (newSettings !== null) {
      const pageFolder = await this.pageStore.createPageFolder(
        parentId,
        insertAfterIndex,
      );
      pageFolder.title = newSettings.title;
      pageFolder.childSettings = newSettings.settings;
      await pageFolder.save();
    }
    document.location.replace('about:blank');
  }

  /**
   * Called whenever the 'Page Settings' item is chosen from the menu.
   */
  _handleMenuSettings() {
    this._showPageSettings(this.currentPage);
  }

  /**
   * Called whenever the 'Debug Info' item is chosen from the menu.
   */
  _handleMenuDebug() {
    openDebugInfo(this.currentPage.id);
  }

  /**
   * Update the current Page with new settings from the Settings dialog.
   *
   * @param {object} newSettings - Settings to apply to the current page.
   */
  _updateCurrentPage(newSettings) {
    const standardNeedsVerification =
      newSettings.scanMode === "standard" &&
      (this.currentPage.scanMode !== "standard" ||
       this.currentPage.url !== newSettings.url);

    const urlChanged = this.currentPage.url !== newSettings.url;
    this.currentPage.title = newSettings.title;
    this.currentPage.url = newSettings.url;
    this.currentPage.scanRateMinutes = newSettings.scanRateMinutes;
    this.currentPage.changeThreshold = newSettings.changeThreshold;
    this.currentPage.ignoreNumbers = newSettings.ignoreNumbers;
    this.currentPage.ignoreDates = newSettings.ignoreDates === true;
    this.currentPage.excludedParts = normaliseParts(newSettings.excludedParts);
    // Turning block counting on shows the tuning bar once, so it is found.
    const blocksNewlyOn = newSettings.countBlocks === true &&
      this.currentPage.countBlocks !== true;
    this.currentPage.countBlocks = newSettings.countBlocks === true;
    this.currentPage.blockTuneBar = newSettings.countBlocks === true &&
      (newSettings.blockTuneBar === true || blocksNewlyOn);
    this.currentPage.translatedPage = newSettings.translatedPage === true;
    this.currentPage.keepSiteState = newSettings.keepSiteState === true;
    this.currentPage.blockMatch = newSettings.blockMatch || 0.9;
    this.currentPage.selectors = newSettings.selectors;
    this.currentPage.contentMode = newSettings.contentMode;
    this.currentPage.requireExactMatchCount =
      newSettings.requireExactMatchCount;
    this.currentPage.partialScan = newSettings.partialScan;
    this.currentPage.scanMode = newSettings.scanMode;
    this.currentPage.scanModeLocked = newSettings.scanModeLocked === true;
    this.currentPage.scanModeAuto = newSettings.scanModeAuto !== false;

    // Choosing a different scan mode, asking for a new check, or changing the
    // URL retrains the page on its next scan (Standard is checked against
    // Dynamic, Dynamic against Popup). Saving other settings leaves the
    // detected mode alone.
    if (newSettings.scanModeChanged || newSettings.scanModeReset || urlChanged) {
      this.currentPage.standardModeVerified = false;
      this.currentPage.dynamicModeVerified = false;
      this.currentPage.scanModeDetected = false;
    }
    this.currentPage.showNotification = newSettings.showNotification;
    this.currentPage.notificationDurationSeconds = newSettings.notificationDurationSeconds;
    this.currentPage.notificationUntilClicked = newSettings.notificationUntilClicked;
    this.currentPage.playNotificationSound = newSettings.playNotificationSound;
    this.currentPage.notificationSoundType = newSettings.notificationSoundType;
    this.currentPage.notificationSoundData = newSettings.notificationSoundData;
    this.currentPage.notificationSoundName = newSettings.notificationSoundName;
    this.currentPage.save();
  }

  /**
   * Called whenever the view dropdown selection changes.
   *
   * @param {view.ViewTypes} viewType - New value of the dropdown.
   */
  _handleViewDropdownChange(viewType) {
    if (this._stopPicker) {
      // Leaving the picker for another view: no refresh of the old one.
      this._pickerLeaving = true;
      this._stopPicker();
    }
    this.viewType = viewType;
    this._refreshView();
  }

  /**
   * The page as it is shown: without the parts this link ignores (a pop-up, a
   * ticker), except while the picker is open, which needs to show them.
   *
   * @param {Page} page - Page being viewed.
   * @param {string} html - A saved snapshot.
   *
   * @returns {string} The snapshot to show.
   */
  _forView(page, html) {
    return this._pickerActive ? html : removeForView(html, page.excludedParts);
  }

  /**
   * Start the "Ignore parts" picker on the page as last saved.
   */
  async _startIgnorePicker() {
    const page = this.currentPage;
    if (!page || this._stopPicker) return;
    this._pickerActive = true;
    const returnTo = this.viewType;
    this.viewType = view.ViewTypes.NEW;
    await this._refreshView();
    const button = document.querySelector('#ignore-parts-button');
    button.disabled = true;
    this._pickerLeaving = false;
    this._stopPicker = startPicker({
      page,
      iframe: document.querySelector('#frame'),
      onChange: (parts) => {
        page.excludedParts = parts;
        page.save();
        // What counts as a change just changed: measure again.
        this._changeSummaries.clear();
        this._measurements.clear();
      },
      onDone: () => {
        this._pickerActive = false;
        this._stopPicker = null;
        button.disabled = false;
        if (!this._pickerLeaving) {
          // Back to the view the user came from, now without the ignored parts.
          this.viewType = returnTo;
          this._refreshView();
        }
        this._pickerLeaving = false;
      },
    });
  }

  /**
   * Show the diff view of the Page, and update the page state to NO_CHANGE.
   *
   * @param {Page} page - Page to view.
   *
   * @returns {Promise} A Promise that fulfils once the view has been updated.
   */
  _showDiff(page) {
    if (page.isChanged()) {
      page.state = Page.stateEnum.NO_CHANGE;
      // 5.3.0.141: viewing a changed page counts as a check, so restart its
      // automatic-scan timer (no repeat scan/alert soon after you looked).
      page.lastAutoscanTime = Date.now();
      page.save();
    }
    this.currentPage = page;
    this.viewType = view.ViewTypes.DIFF;
    return this._refreshView();
  }

  /**
   * Show the Page settings dialog.
   *
   * @param {Page} page - Page to edit.
   */
  async _showPageSettings(page, ownTab = false) {
    this.currentPage = page;
    const newSettings = await dialog.openPageDialog(page);
    if (newSettings !== null) {
      this._updateCurrentPage(newSettings);
    }
    if (ownTab) {
      // Opened in its own tab from the sidebar: just close it, so the page the
      // user was looking at is still there.
      await this._closeTemporarySettingsTab();
    } else {
      document.location.replace(getMainDiffUrl(this.currentPage.id));
    }
  }

  /**
   * Show the PageFolder settings dialog.
   *
   * @param {PageFolder} pageFolder - PageFolder to edit.
   */
  async _showGlobalSettings() {
    const result = await dialog.openGlobalSettingsDialog(
      await loadGlobalDefaults(), this._deleteAllSpec(PageStore.ROOT_ID, ''));
    if (result) {
      await browser.storage.local.set({[GLOBAL_KEY]: result.settings});
      if (result.applyDescendants) {
        const count = await applySettingsToPages(
          this.pageStore.getPageList(), result.settings, result.groups);
        console.info(`Global settings applied to ${count} links.`);
      }
      if (result.sort && result.sort.enabled) {
        const count = await this.pageStore.sortAlphabetically(
          PageStore.ROOT_ID,
          {recursive: true, foldersFirst: result.sort.foldersFirst});
        console.info(`Sorted ${count} folders alphabetically.`);
      }
    }
    await this._closeTemporarySettingsTab();
  }

  /**
   * What the "Delete all pages" button of the folder / global settings needs:
   * live counts, and the deletion itself.
   *
   * @param {string} folderId - Folder to empty (ROOT_ID = the whole list).
   * @param {string} name - Name of the folder, for the messages.
   */
  _deleteAllSpec(folderId, name) {
    const store = this.pageStore;
    const isGlobal = folderId === PageStore.ROOT_ID;
    return {
      scope: isGlobal ? 'global' : 'folder',
      name,
      count: () => ({
        pages: store.getDescendantPages(folderId).filter(
          (item) => item instanceof Page).length,
        folders: store.getDescendantFolders(folderId).length,
      }),
      run: (includeFolders, onProgress) =>
        store.deleteAllPages(folderId, {includeFolders, onProgress}),
    };
  }

  async _showPageFolderSettings(pageFolder) {
    const newSettings = await dialog.openPageFolderDialog(
      pageFolder, await creationDefaults(this.pageStore, pageFolder.id),
      this._deleteAllSpec(pageFolder.id, pageFolder.title));
    if (newSettings !== null) {
      pageFolder.title = newSettings.title;
      pageFolder.childSettings = newSettings.settings;
      await pageFolder.save();
      if (newSettings.applyDescendants) {
        const count = await applySettingsToPages(
          this.pageStore.getDescendantPages(pageFolder.id),
          newSettings.settings, newSettings.groups);
        console.info(`Folder settings applied to ${count} links.`);
      }
      if (newSettings.sort && newSettings.sort.enabled) {
        const count = await this.pageStore.sortAlphabetically(
          pageFolder.id,
          {recursive: true, foldersFirst: newSettings.sort.foldersFirst});
        console.info(`Sorted ${count} folders alphabetically.`);
      }
    }
    await this._closeTemporarySettingsTab();
  }

  /**
   * Close only the current extension settings tab.
   * Called after settings are saved or the dialog is cancelled.
   */
  async _closeTemporarySettingsTab() {
    try {
      const currentTab = await browser.tabs.getCurrent();
      const mainUrl = browser.runtime.getURL('app/main/main.html');

      if (!window.location.href.startsWith(mainUrl) ||
          !currentTab || !Number.isInteger(currentTab.id)) {
        console.warn('Temporary settings tab could not be identified.');
        return;
      }

      await browser.tabs.remove(currentTab.id);
    } catch (error) {
      console.error('Unable to close settings tab:', error);
    }
  }


  /**
   * Refresh the view, reloading any necessary HTML from storage.
   */
  async _refreshView() {
    const page = this.currentPage;

    switch (this.viewType) {
      case view.ViewTypes.OLD: {
        const html = _updateHeader(
          page,
          this._forView(page, (await loadHtml(page, PageStore.htmlTypes.OLD)) || ''),
        );
        view.viewOld(page, html);
        break;
      }

      case view.ViewTypes.NEW: {
        const html = _updateHeader(
          page,
          this._forView(page, (await loadHtml(page, PageStore.htmlTypes.NEW)) || ''),
        );
        view.viewNew(page, html);
        break;
      }

      case view.ViewTypes.DIFF:
      default: {
        // If the page text did not change (only markup, hidden ids or styles
        // differ), highlighting would mark words that did not change, so show
        // the new page as it is and say so.
        if (this._previewAllFor === page.id && page.countBlocks === true) {
          // Tuning preview: the old page is treated as empty, so every block of
          // the new page counts as changed. Nothing is saved.
          const html = (await loadHtml(page, PageStore.htmlTypes.NEW)) || '';
          const result = await __.diffAllChanged(page, html);
          this._diffNotes.set(diffKey(page), result.summary);
          setChangeNavText('');
          __.viewDiff(page, _updateHeader(page, result.html), true);
          break;
        }
        const measured = await this._getMeasurement(page);
        if (measured.size === 0 &&
            page.contentMode !== Page.contentModeEnum.HTML) {
          // "Nothing counted": the new page as it is, but still without the parts
          // this link ignores (an ad, a ticker), as in every other view.
          const html = _updateHeader(
            page,
            this._forView(page, (await loadHtml(page, PageStore.htmlTypes.NEW)) || ''),
          );
          __.viewDiff(page, html, false);
        } else {
          const result = await loadDiff(page);
          this._diffNotes.set(diffKey(page), result.summary);
          setChangeNavText(this._charsText(page, result.summary));
          __.viewDiff(page, _updateHeader(page, result.html), true);
        }
      }
    }

    // Not awaited: the page is already showing, the size appears when ready.
    this._showChangeSize(page);
    this._showLiveMatch(page);
  }

  /**
   * @param {Page} page - Page being viewed.
   * @param {object} summary - The summary of the comparison.
   *
   * @returns {string} What the Next / Previous count shows: without block
   * counting, the exact number of characters changed ('' when counting blocks).
   */
  _charsText(page, summary) {
    if (page.countBlocks === true || !summary ||
        !Number.isFinite(summary.characters) || summary.characters <= 0) {
      return '';
    }
    const n = summary.characters.toLocaleString();
    return `${n} ${summary.characters === 1 ? 'character' : 'characters'} changed`;
  }

  /**
   * The block tuning bar (the Alike slider). It is a setting: it stays out of
   * the normal bar. Turning block counting on in Page Settings shows it; its
   * finished button hides it; the "Show tuning bar" button next to the block
   * option in Page Settings brings it back. Only in View Changes of a link that
   * counts blocks.
   *
   * @param {Page} page - Page being viewed.
   */
  _showLiveMatch(page) {
    const open = this.viewType === view.ViewTypes.DIFF &&
      page.countBlocks === true && page.blockTuneBar === true;
    const strip = document.querySelector('#tune-bar');
    strip.classList.toggle('hidden', !open);
    if (!open) return;
    document.querySelector('#tune-all').checked = this._previewAllFor === page.id;
    const percent = Math.round((page.blockMatch || 0.6) * 100);
    document.querySelector('#tune-slider').value = String(percent);
    document.querySelector('#tune-value').textContent = `${percent}%`;
    // The counts at each setting, from the last comparison of this page.
    const notes = this._diffNotes.get(diffKey(page));
    const counts = notes && notes.blockCounts;
    strip.title = 'How alike a block must be to a block of the old page to count ' +
      'as the same, for this link. Slide it and, when you let go, the counts ' +
      'and highlights update. The tick hides this bar.' + (counts ?
        '\nBlocks at each setting: ' + Object.keys(counts).map(Number)
          .sort((a, b) => b - a).map((p) => `${p}%: ${counts[p]}`).join(', ') :
        '');
  }

  _bindLiveMatch() {
    document.querySelector('#tune-hide').addEventListener('click', () => {
      const page = this.currentPage;
      if (!page) return;
      page.blockTuneBar = false;
      page.save();
      this._showLiveMatch(page);
    });
    document.querySelector('#tune-all').addEventListener('change', async (event) => {
      const page = this.currentPage;
      if (!page) return;
      this._previewAllFor = event.target.checked ? page.id : null;
      view.keepScrollOnNextView();
      this._diffNotes.clear();
      await this._refreshView();
    });
    const slider = document.querySelector('#tune-slider');
    const label = document.querySelector('#tune-value');
    let timer = null;
    let version = 0;
    // While the slider is dragged only its number follows; the page is compared
    // again when it is RELEASED (the change event; also each arrow-key step).
    slider.addEventListener('input', () => {
      label.textContent = `${slider.value}%`;
    });
    slider.addEventListener('change', () => {
      label.textContent = `${slider.value}%`;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const page = this.currentPage;
        if (!page) return;
        const mine = ++version;
        view.keepScrollOnNextView();
        page.blockMatch = Number(slider.value) / 100;
        page.save();
        this._changeSummaries.clear();
        this._measurements.clear();
        this._diffNotes.clear();
        await this._refreshView();
        if (mine !== version) return;
        slider.focus();
      }, 100);
    });
  }

  /**
   * Measure the change between the old and the new version of the page (once
   * per pair of scans).
   *
   * @param {Page} page - Page being viewed.
   *
   * @returns {Promise<{size: ?number, environment: ?object}>} See
   * measurePageChange(); size is null if it could not be measured.
   */
  async _getMeasurement(page) {
    const key = [page.id, page.oldScanTime, page.newScanTime,
      page.ignoreNumbers, page.ignoreDates, page.countBlocks, page.blockMatch,
      page.contentMode, page.selectors, excludedKey(page)].join('|');
    let measured = this._measurements.get(key);
    if (measured === undefined) {
      try {
        measured = await measurePageChange(page);
      } catch (error) {
        __.log(`Could not measure the change on '${page.title}': ${error}`);
        measured = {size: null, environment: null};
      }
      this._measurements.set(key, measured);
    }
    return measured;
  }

  /**
   * Measure the biggest change between the old and the new version of the page
   * and show it in the "View Changes" dropdown option and under the title.
   *
   * @param {Page} page - Page being viewed.
   */
  async _showChangeSize(page) {
    const history = page.changeSizes || [];
    const key = [page.id, page.oldScanTime, page.newScanTime,
      page.changeThreshold, page.ignoreNumbers, page.countBlocks, page.contentMode,
      page.selectors, excludedKey(page), history.length,
      history.length ? history[history.length - 1].time : ''].join('|');
    // The Changes view knows exactly which visible text was highlighted; that
    // character count is the change size shown, since it is what the user sees.
    const diffSummary = this._diffNotes.get(diffKey(page));
    const shownSize = diffSummary ? diffSummary.characters : null;
    let summary = this._changeSummaries.get(key + '|' + shownSize);
    if (summary === undefined) {
      try {
        // What is normal for this page comes from its recorded scans, so the
        // size of this change can be judged against it.
        const measured = await this._getMeasurement(page);
        summary = page.countBlocks === true && diffSummary &&
          Number.isFinite(diffSummary.blocks) ?
          describeBlocks(diffSummary.blocks, page.changeThreshold,
            diffSummary.blockCounts,
            Math.round((page.blockMatch || 0.6) * 100)) :
          describeChange(
            shownSize == null ? measured.size : shownSize,
            page.changeThreshold, history);
        // If the two versions were captured at a different zoom or window
        // width, say so: pages can lay out differently and show different
        // content at different sizes.
        if (summary && measured.environment) {
          summary = {
            ...summary,
            short: `${summary.short}, ${measured.environment.short}`,
            note: `${summary.note}\n${measured.environment.note}`,
          };
        }
      } catch (error) {
        __.log(`Could not measure the change on '${page.title}': ${error}`);
        summary = null;
      }
      this._changeSummaries.set(key + '|' + shownSize, summary);
    }
    // Say what the diff highlighted (known once the Changes view has loaded).
    const highlighted = describeHighlights(diffSummary) +
      (page.lastScanNote ? `
${page.lastScanNote}` : '');
    if (summary && highlighted) {
      summary = {...summary, note: `${summary.note}
${highlighted}`};
    }
    // The user may have moved to another page while this was measured.
    if (this.currentPage && this.currentPage.id === page.id) {
      view.showChangeSize(page.id, summary);
    }
  }
}

/**
 * Measure the biggest change between the stored old and new HTML of a page,
 * the same way a scan does, in the units of the Change Threshold setting.
 *
 * @param {Page} page - Page to measure.
 *
 * @returns {Promise<{size: ?number, environment: ?object}>} size in characters
 * (null if either version is missing) and, when the two versions were captured
 * at a different zoom or window width, a description of that.
 */
async function measurePageChange(page) {
  const oldHtml = await PageStore.loadHtml(page.id, PageStore.htmlTypes.OLD);
  const newHtml = await PageStore.loadHtml(page.id, PageStore.htmlTypes.NEW);
  if (!oldHtml || !newHtml) {
    return {size: null, environment: null};
  }
  const environment = compareCaptures(readStamp(oldHtml), readStamp(newHtml));
  let prev = new ContentData(oldHtml, null);
  let next = new ContentData(newHtml, null);
  if (page.selectors) {
    try {
      prev = new ContentData(
        oldHtml, await matchHtmlWithSelector(oldHtml, page.selectors));
      next = new ContentData(
        newHtml, await matchHtmlWithSelector(newHtml, page.selectors));
    } catch (error) {
      __.log(`Selectors could not be applied when measuring: ${error}`);
    }
  }
  return {size: getChangeSize(prev, next, page), environment};
}

/**
 * Load the HTMLs of the specified page, perform a diff and return the
 * highlighted HTML.
 *
 * @param {Page} page - Page object to load.
 *
 * @returns {Promise} A promise that fulfils with the highlighted HTML string.
 */
async function loadDiff(page) {
  const oldHtml = await loadHtml(page, PageStore.htmlTypes.OLD);
  const newHtml = await loadHtml(page, PageStore.htmlTypes.NEW);
  return await __.diffWithSummary(page, oldHtml, newHtml);
}

/**
 * @param {Page} page - Page being viewed.
 *
 * @returns {string} Key for the page and its current pair of scans.
 */
function excludedKey(page) {
  return (page.excludedParts || []).map((part) => part.selector).join(',');
}

function diffKey(page) {
  return [page.id, page.oldScanTime, page.newScanTime].join('|');
}

/**
 * @param {?{count: number, characters: number, top: string[]}} summary - From
 * the diff.
 *
 * @returns {string} A line for the hover text saying what was highlighted, or
 * '' if nothing was.
 */
function describeHighlights(summary) {
  if (!summary || !summary.count) return '';
  const places = summary.count === 1 ? '1 place' : `${summary.count} places`;
  const blocks = summary.blocks ? `${summary.blocks} block${summary.blocks === 1 ? '' : 's'}, ` : '';
  return `Highlighted text (${places}, ${blocks}${summary.rawCharacters || summary.characters} characters): ` +
    summary.top.map((text) => `“${text}”`).join(', ') +
    (summary.count > summary.top.length ? ', ...' : '');
}

/**
 * Load the specified Page HTML from the PageStore.
 *
 * @param {Page} page - Page to load.
 * @param {string} htmlType - PageStore.htmlTypes string identifying the HTML
 * type.
 * @returns {Promise} A Promise to be fulfilled with the requested HTML, or
 * null if the HTML does not exist in storage.
 */
async function loadHtml(page, htmlType) {
  // Marks other add-ons drew into the page (HIB badges) are not page content.
  const html = stripAddonMarks(await PageStore.loadHtml(page.id, htmlType));

  if (html == null) {
    __.log(`Could not load '${page.title}' ${htmlType} HTML from storage`);
  }
  return html;
}

/**
 * Update the HTML header with a <base href> for the page.
 *
 * @param {Page} page - Page to update.
 * @param {string} html - HTML page content type.
 * @returns {string} Updated HTML page content.
 */
function _updateHeader(page, html) {
  // @TODO: Only add if there's no existing <base href> tag
  return `<base href="${page.url}" target="_top">` + absolutizeCssUrls(html, page.url);
}

/**
 * URS_VIEWER_ABSOLUTE_CSS_URLS_V1: addresses inside a page's own CSS (for example
 * body{background:url("/sun.jpg")}) are relative to the site. A saved Standard page
 * is shown inside a frame, so make each one a full address (as Dynamic captures
 * already do) instead of relying on the frame's <base>. Touches only url(...) and
 * @import inside <style> blocks and style="" attributes; page text is never changed.
 *
 * @param {string} html - Saved page HTML.
 * @param {string} baseUrl - The page's address.
 * @returns {string} HTML with CSS addresses made absolute.
 */
export function absolutizeCssUrls(html, baseUrl) {
  if (!html || !baseUrl || !/url\(|@import/i.test(html)) return html || '';
  // In a style="" attribute the quotes are saved as &quot; / &#34; / &#39;
  // (url(&quot;https://...&quot;)); they are quotes, not part of the address.
  // URS_CSS_URLS_FROM_SHEET_V1: a stylesheet copied into the page keeps addresses that
  // are relative to the stylesheet's own file (img/bg.jpg in /theme/style.css), so they
  // are resolved against that file's address, kept on the <style> tag, not the page's.
  const fix = (css, base = baseUrl) => css.replace(/url\(\s*(&quot;|&#34;|&#39;|["']?)([^)]*?)\1\s*\)/gi, (m, q, u) => {
    const value = u.trim();
    if (/["']|&quot;|&#3[49];/.test(value)) return m;
    if (!value || /^(data:|https?:|\/\/|#|about:|blob:|moz-extension:)/i.test(value)) return m;
    try { return `url(${q}${new URL(value, base).href}${q})`; } catch (e) { return m; }
  }).replace(/@import\s+(["'])([^"']+)\1/gi, (m, q, u) => {
    if (/^(data:|https?:|\/\/)/i.test(u)) return m;
    try { return `@import ${q}${new URL(u, base).href}${q}`; } catch (e) { return m; }
  });
  return html
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (m, o, css, c) => {
      const sheet = o.match(/data-updatescan-inline-stylesheet\s*=\s*"([^"]+)"/i);
      let base = baseUrl;
      if (sheet) { try { base = new URL(sheet[1].replace(/&amp;/g, '&'), baseUrl).href; } catch (e) { base = baseUrl; } }
      return o + fix(css, base) + c;
    })
    .replace(/(\sstyle\s*=\s*)(")([^"]*)(")/gi, (m, pre, q1, css, q2) => pre + q1 + fix(css) + q2)
    .replace(/(\sstyle\s*=\s*)(')([^']*)(')/gi, (m, pre, q1, css, q2) => pre + q1 + fix(css) + q2);
}
