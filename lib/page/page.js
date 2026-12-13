import {normaliseParts} from '/lib/scan/excluded_parts.js';
import {Storage} from '/lib/util/storage.js';
import {log} from '/lib/util/log.js';

// Allow function mocking
export const __ = {
  log: (...args) => log(...args),
};

/**
 * Class representing a webpage.
 */
export class Page {
  /**
   * @returns {object} Default values for new Pages.
   */
  static get DEFAULTS() {
    return {
      title: 'New Page',
      url: null,
      scanRateMinutes: 24 * 60,
      changeThreshold: 100,
      ignoreNumbers: false,
      ignoreDates: false,
      excludedParts: [],
      countBlocks: false,
      blockTuneBar: false,
      translatedPage: false,
      keepSiteState: false,
      blockMatch: 0.6,
      encoding: null,
      highlightChanges: true,
      highlightColour: '#ffff66',
      markChanges: false,
      doPost: false,
      postParams: null,
      state: Page.stateEnum.NO_CHANGE,
      lastAutoscanTime: null,
      oldScanTime: null,
      newScanTime: null,
      selectors: null,
      contentMode: Page.contentModeEnum.TEXT,
      requireExactMatchCount: false,
      partialScan: false,

      // Scan method. Standard uses fast fetch with automatic rendered fallback;
      // dynamic always uses the rendered-browser capture path.
      scanMode: "standard",
      // When true the scan mode is never changed automatically, whatever happens.
      scanModeLocked: false,
      // Automatic: the best scan mode is worked out on the first scan, then kept.
      scanModeAuto: true,
      scanModeDetected: false,
      standardModeVerified: false,
      dynamicModeVerified: false,

      // Per-page notification controls.
      showNotification: true,
      notificationDurationSeconds: 5,
      notificationUntilClicked: false,
      playNotificationSound: false,
      notificationSoundType: "default",
      notificationSoundData: null,
      notificationSoundName: null,

      // How big the changes seen on recent scans were (characters, in the
      // units of changeThreshold). Shown in the page settings so a threshold
      // can be chosen from real numbers. Newest last, at most MAX_CHANGE_SIZES.
      changeSizes: [],

      // What the last scan decided and why (shown in the Changes view hover).
      lastScanNote: '',
      // Which scan mode actually did the last scan: standard, dynamic or popup.
      lastScanMode: null,
      outageFirstAt: null,
      outageCheckAt: null,
      outageNotified: false,
      outageError: '',
    };
  }

  /**
   * @returns {number} How many recent change sizes a Page remembers.
   */
  static get MAX_CHANGE_SIZES() {
    return 20;
  }

  /**
   * @returns {object} Enumeration of Page change states. Any value other
   * than NO_CHANGE or CHANGE indicates an error.
   */
  static get stateEnum() {
    return {
      NO_CHANGE: 'no_change',
      CHANGED: 'changed',
      ERROR: 'error',
      DOWN: 'down',
    };
  }

  /**
   * @returns {{HTML: string, TEXT: string, IGNORE: string}} Enumeration of
   *   page content mode.
   */
  static get contentModeEnum() {
    return {
      IGNORE: 'ignore',
      HTML: 'html',
      TEXT: 'text',
    };
  }

  /**
   * @param {string} id - ID of the Page.
   * @returns {string} Storage key for the Page object.
   */
  static _KEY(id) {
    return 'page:' + id;
  }

  /**
   * @param {string} key - Storage key for the Page object.
   *
   * @returns {?string} Page ID, or null if the key is not for a Page
   * object.
   */
  static idFromKey(key) {
    const matches = key.match('^page:(.*)$');
    if (matches == null) {
      return null;
    } else {
      return matches[1];
    }
  }

  /**
   * @param {string} key - Storage key.
   *
   * @returns {boolean} True if the key is for a Page object.
   */
  static isPageKey(key) {
    return Page.idFromKey(key) !== null;
  }

  /**
   * @param {string} id - ID of the page.
   * @param {object} data - Serialised Page object from storage.
   *
   * @property {string} id - ID of the page.
   * @property {string} title - Title of the page.
   * @property {string} url - URL of the page.
   * @property {number} scanRateMinutes - Number of minutes between scans. Zero
   * means manual scan only.
   * @property {number} changeThreshold - Number of characters changed before
   * signalling that a change has occurred.
   * @property {boolean} ignoreNumbers - Don't trigger if only a number has
   * changed.
   * @property {?string} encoding - Text encoding of the page.
   * @property {boolean} highlightChanges - Whether to highlight changed text.
   * @property {string} highlightColour - HTML colour string to use for
   * highlighting.
   * @property {boolean} markChanges - Whether to mark changes with << >>.
   * @property {boolean} doPost - Perform a POST request instead of a GET.
   * @property {boolean} postParams - POST parameters to use if doPost is true.
   * @property {Page.stateEnum} state - Current scan state of the page.
   * @property {number} lastAutoscanTime - Time that this page was last
   * autoscanned (ms since Unix epoch).
   * @property {number} oldScanTime - Time when the OLD HTML was last updated
   * (ms since Unix epoch).
   * @property {number} newScanTime - Time when the NEW HTML was last updated
   * (ms since Unix epoch).
   * @property {string} selectors - Selectors separated by comma.
   * @property {contentModeEnum|string} contentMode - Mode used for content
   *   comparison.
   * @property {boolean} requireExactMatchCount - True if part count should
   *   match.
   * @property {boolean} partialScan - True if selectors should be used for
   *   selecting parts of the page to scan.
   */
  constructor(
    id,
    {
      title = Page.DEFAULTS.title,
      url = Page.DEFAULTS.url,
      scanRateMinutes = Page.DEFAULTS.scanRateMinutes,
      changeThreshold = Page.DEFAULTS.changeThreshold,
      ignoreNumbers = Page.DEFAULTS.ignoreNumbers,
      ignoreDates = Page.DEFAULTS.ignoreDates,
      excludedParts = Page.DEFAULTS.excludedParts,
      countBlocks = Page.DEFAULTS.countBlocks,
      blockTuneBar = Page.DEFAULTS.blockTuneBar,
      translatedPage = Page.DEFAULTS.translatedPage,
      keepSiteState = Page.DEFAULTS.keepSiteState,
      blockMatch = Page.DEFAULTS.blockMatch,
      encoding = Page.DEFAULTS.encoding,
      highlightChanges = Page.DEFAULTS.highlightChanges,
      highlightColour = Page.DEFAULTS.highlightColour,
      markChanges = Page.DEFAULTS.markChanges,
      doPost = Page.DEFAULTS.doPost,
      postParams = Page.DEFAULTS.postParams,
      state = Page.DEFAULTS.state,
      lastAutoscanTime = Page.DEFAULTS.lastAutoscanTime,
      oldScanTime = Page.DEFAULTS.oldScanTime,
      newScanTime = Page.DEFAULTS.newScanTime,
      selectors = Page.DEFAULTS.selectors,
      contentMode = Page.DEFAULTS.contentMode,
      requireExactMatchCount = Page.DEFAULTS.requireExactMatchCount,
      partialScan = Page.DEFAULTS.partialScan,
      scanMode = Page.DEFAULTS.scanMode,
      scanModeLocked = Page.DEFAULTS.scanModeLocked,
      scanModeAuto = Page.DEFAULTS.scanModeAuto,
      // No default on purpose: links saved by older versions have none, and
      // their detection state is worked out below.
      scanModeDetected,
      standardModeVerified = Page.DEFAULTS.standardModeVerified,
      dynamicModeVerified = Page.DEFAULTS.dynamicModeVerified,
      showNotification = Page.DEFAULTS.showNotification,
      notificationDurationSeconds = Page.DEFAULTS.notificationDurationSeconds,
      notificationUntilClicked = Page.DEFAULTS.notificationUntilClicked,
      playNotificationSound = Page.DEFAULTS.playNotificationSound,
      notificationSoundType = Page.DEFAULTS.notificationSoundType,
      notificationSoundData = Page.DEFAULTS.notificationSoundData,
      notificationSoundName = Page.DEFAULTS.notificationSoundName,
      changeSizes = Page.DEFAULTS.changeSizes,
      lastScanNote = Page.DEFAULTS.lastScanNote,
      lastScanMode = Page.DEFAULTS.lastScanMode,
      outageFirstAt = Page.DEFAULTS.outageFirstAt,
      outageCheckAt = Page.DEFAULTS.outageCheckAt,
      outageNotified = Page.DEFAULTS.outageNotified,
      outageError = Page.DEFAULTS.outageError,
    },
  ) {
    this.id = id;
    this.title = title;
    this.url = url;
    this.scanRateMinutes = scanRateMinutes;
    this.changeThreshold = changeThreshold;
    this.ignoreNumbers = ignoreNumbers;
    this.ignoreDates = ignoreDates === true;
    this.excludedParts = normaliseParts(excludedParts);
    this.countBlocks = countBlocks === true;
    this.blockTuneBar = blockTuneBar === true;
    this.translatedPage = translatedPage === true;
    this.keepSiteState = keepSiteState === true;
    this.blockMatch = Number(blockMatch) >= 0.01 && Number(blockMatch) <= 1 ?
      Number(blockMatch) : Page.DEFAULTS.blockMatch;
    this.encoding = encoding;
    this.highlightChanges = highlightChanges;
    this.highlightColour = highlightColour;
    this.markChanges = markChanges;
    this.doPost = doPost;
    this.postParams = postParams;
    this.state = state;
    this.lastAutoscanTime = lastAutoscanTime;
    this.oldScanTime = oldScanTime;
    this.newScanTime = newScanTime;
    this.selectors = selectors;
    this.contentMode = contentMode;
    this.requireExactMatchCount = requireExactMatchCount;
    this.partialScan = partialScan;
    this.scanMode = scanMode;
    this.scanModeLocked = scanModeLocked === true;
    // A locked link is a fixed mode, never Automatic.
    this.scanModeAuto = this.scanModeLocked ? false : scanModeAuto !== false;
    this.scanModeDetected = scanModeDetected !== undefined ?
      scanModeDetected === true :
      this.scanModeAuto && (
        (scanMode === 'standard' && standardModeVerified === true) ||
        (scanMode === 'dynamic' && dynamicModeVerified === true) ||
        scanMode === 'popup');
    this.standardModeVerified = standardModeVerified;
    this.dynamicModeVerified = dynamicModeVerified;
    this.showNotification = showNotification;
    this.notificationDurationSeconds = notificationDurationSeconds;
    this.notificationUntilClicked = notificationUntilClicked;
    this.playNotificationSound = playNotificationSound;
    this.notificationSoundType = notificationSoundType;
    this.notificationSoundData = notificationSoundData;
    this.notificationSoundName = notificationSoundName;
    this.changeSizes = Array.isArray(changeSizes) ? [...changeSizes] : [];
    this.lastScanNote = lastScanNote || '';
    this.lastScanMode = ['standard', 'dynamic', 'popup'].includes(lastScanMode) ? lastScanMode : null;
    this.outageFirstAt = Number.isFinite(outageFirstAt) ? outageFirstAt : null;
    this.outageCheckAt = Number.isFinite(outageCheckAt) ? outageCheckAt : null;
    this.outageNotified = outageNotified === true;
    this.outageError = typeof outageError === 'string' ? outageError.slice(0, 240) : '';
  }

  /**
   * Remember how big a change seen on a scan was.
   *
   * @param {number} size - Size of the change in characters.
   * @param {number} [time] - When it was seen (ms since Unix epoch).
   */
  recordChangeSize(size, time = Date.now()) {
    this.changeSizes.push({time: time, size: size});
    const extra = this.changeSizes.length - Page.MAX_CHANGE_SIZES;
    if (extra > 0) {
      this.changeSizes.splice(0, extra);
    }
  }

  /**
   * Convert the Page instance to an object suitable for storage.
   *
   * @returns {object} Object suitable for storage.
   */
  _toObject() {
    return {
      title: this.title,
      url: this.url,
      scanRateMinutes: this.scanRateMinutes,
      changeThreshold: this.changeThreshold,
      ignoreNumbers: this.ignoreNumbers,
      ignoreDates: this.ignoreDates,
      excludedParts: this.excludedParts,
      countBlocks: this.countBlocks,
      blockTuneBar: this.blockTuneBar,
      translatedPage: this.translatedPage,
      keepSiteState: this.keepSiteState,
      blockMatch: this.blockMatch,
      encoding: this.encoding,
      highlightChanges: this.highlightChanges,
      highlightColour: this.highlightColour,
      markChanges: this.markChanges,
      doPost: this.doPost,
      postParams: this.postParams,
      state: this.state,
      lastAutoscanTime: this.lastAutoscanTime,
      oldScanTime: this.oldScanTime,
      newScanTime: this.newScanTime,
      selectors: this.selectors,
      contentMode: this.contentMode,
      requireExactMatchCount: this.requireExactMatchCount,
      partialScan: this.partialScan,
      scanMode: this.scanMode,
      scanModeLocked: this.scanModeLocked,
      scanModeAuto: this.scanModeAuto,
      scanModeDetected: this.scanModeDetected,
      standardModeVerified: this.standardModeVerified,
      dynamicModeVerified: this.dynamicModeVerified,
      showNotification: this.showNotification,
      notificationDurationSeconds: this.notificationDurationSeconds,
      notificationUntilClicked: this.notificationUntilClicked,
      playNotificationSound: this.playNotificationSound,
      notificationSoundType: this.notificationSoundType,
      notificationSoundData: this.notificationSoundData,
      notificationSoundName: this.notificationSoundName,
      changeSizes: this.changeSizes,
      lastScanNote: this.lastScanNote,
      lastScanMode: this.lastScanMode,
      outageFirstAt: this.outageFirstAt,
      outageCheckAt: this.outageCheckAt,
      outageNotified: this.outageNotified,
      outageError: this.outageError,
    };
  }

  /**
   * @returns {object} Object suitable for backups, excluding current scan
   * state.
   */
  backup() {
    return {
      type: 'Page',
      // UPDATESCAN_COMPLETE_SETTINGS_BACKUP_V1
      scanMode: this.scanMode,
      scanModeLocked: this.scanModeLocked,
      scanModeAuto: this.scanModeAuto,
      showNotification: this.showNotification,
      notificationDurationSeconds: this.notificationDurationSeconds,
      notificationUntilClicked: this.notificationUntilClicked,
      playNotificationSound: this.playNotificationSound,
      notificationSoundType: this.notificationSoundType,
      notificationSoundData: this.notificationSoundData,
      notificationSoundName: this.notificationSoundName,
      title: this.title,
      url: this.url,
      scanRateMinutes: this.scanRateMinutes,
      changeThreshold: this.changeThreshold,
      ignoreNumbers: this.ignoreNumbers,
      ignoreDates: this.ignoreDates,
      excludedParts: this.excludedParts,
      countBlocks: this.countBlocks,
      blockTuneBar: this.blockTuneBar,
      translatedPage: this.translatedPage,
      keepSiteState: this.keepSiteState,
      blockMatch: this.blockMatch,
      encoding: this.encoding,
      highlightChanges: this.highlightChanges,
      highlightColour: this.highlightColour,
      markChanges: this.markChanges,
      doPost: this.doPost,
      postParams: this.postParams,
      selectors: this.selectors,
      contentMode: this.contentMode,
      requireExactMatchCount: this.requireExactMatchCount,
      partialScan: this.partialScan,
      // state: this.state,
      // lastAutoscanTime: this.lastAutoscanTime,
      // oldScanTime: this.oldScanTime,
      // newScanTime: this.newScanTime,
    };
  }

  /**
   * Load the Page from storage. If it doesn't exist or an error occurs,
   * an empty default Page is returned.
   *
   * @param {string} id - ID of the Page.
   *
   * @returns {Promise} A Promise that fulfils with a Page object.
   */
  static async load(id) {
    try {
      const data = (await Storage.load(Page._KEY(id))) || {};
      return new Page(id, data);
    } catch (error) {
      __.log(`ERROR: Page.load: ${error}`);
      return new Page(id, {});
    }
  }

  /**
   * Check if the Page still exists in storage. This might not be the case if
   * it was deleted by another process, for example.
   *
   * @returns {Promise} A Promise that fulfils with a boolean indicating Whether
   * the page exists in storage.
   */
  async existsInStorage() {
    try {
      const data = await Storage.load(Page._KEY(this.id));
      return data !== undefined;
    } catch (error) {
      __.log(`ERROR: Page.existsInStorage: ${error}`);
    }
    return false;
  }

  /**
   * Save the Page to storage.
   *
   * @returns {Promise} An empty Promise that fulfils when the operation is
   * finished. Errors are logged and ignored.
   */
  async save() {
    try {
      await Storage.save(Page._KEY(this.id), this._toObject());
    } catch (error) {
      __.log(`ERROR: Page.save: ${error}`);
    }
    return {};
  }

  /**
   * Delete the Page from storage.
   *
   * @returns {Promise} An empty Promise that fulfils when the operation is
   * finished. Errors are logged and ignored.
   */
  async delete() {
    try {
      await Storage.remove(Page._KEY(this.id));
    } catch (error) {
      __.log(`ERROR: Page.delete: ${error}`);
    }
    return {};
  }

  /**
   * @returns {boolean} True if the Page state is CHANGED.
   */
  isChanged() {
    return this.state === Page.stateEnum.CHANGED;
  }

  /**
   * @returns {boolean} True if the Page state is ERROR.
   */
  isError() {
    return this.state === Page.stateEnum.ERROR;
  }
}
