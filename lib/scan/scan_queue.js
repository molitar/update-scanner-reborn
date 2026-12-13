import {scanPage} from './scan.js';
import {Page} from '/lib/page/page.js';
import {waitForMs} from '/lib/util/promise.js';

// Allow function mocking
export const __ = {
  scanPage: (...args) => scanPage(...args),
  waitForMs: (...args) => waitForMs(...args),
};

// Wait between scanning pages
const SCAN_IDLE_MS = 2000;

/**
 * @typedef {object} ScanResult
 * @property {integer} majorChanges Number of pages that had major changes
 * when scanned.
 * @property {integer} scanCount Number of pages that were scanned.
 */

/**
 * @callback ScanCompleteHandler
 * @param {ScanResult} scanResult - Object containing the result of the scan.
 */

/**
 * Class to maintain a queue of pages to scan.
 */
export class ScanQueue {
  /**
   * Create a new empty queue.
   */
  constructor() {
    // UPDATESCAN_BUSY_INDICATOR_V1
    this.currentPageId = null;
    this.scanStateRevision = 0;
    this._scanStateHandler = null;
    this.queue = [];
    this._priorityPageIds = new Set();
    this._scanCompleteHandler = null;
    this._isScanning = false;
    this._isManualScan = false;
  }

  /**
   * Bind a handler to call whenever a scan is completed.
   *
   * @param {ScanCompleteHandler} handler - Called when a scan completes.
   */
  bindScanState(handler) {
    this._scanStateHandler = handler;
  }

  _setCurrentPage(pageId) {
    this.currentPageId = pageId == null ? null : String(pageId);
    this.scanStateRevision++;
    if (this._scanStateHandler) {
      this._scanStateHandler({
        pageId: this.currentPageId,
        revision: this.scanStateRevision,
      });
    }
  }

  bindScanComplete(handler) {
    this._scanCompleteHandler = handler;
  }

  /**
   * Add a list of pages to the queue. Ignore pages that are already queued.
   *
   * @param {Array.<Page>} pageList - List of pages to add to the queue.
   */
  // UPDATESCAN_MANUAL_QUEUE_PRIORITY_V1
  add(pageList) {
    for (const page of pageList) {
      if (!page || page.id == null) continue;
      const id = String(page.id);
      if (id === this.currentPageId ||
          this.queue.some(item => String(item.id) === id)) continue;
      this.queue.push(page);
    }
  }

  /**
   * Empty the queue: nothing that is waiting will be scanned. A scan already
   * in progress is left to finish (it cannot be interrupted safely).
   *
   * @returns {number} How many waiting pages were removed.
   */
  clear() {
    const removed = this.queue.length;
    this.queue = [];
    this._priorityPageIds.clear();
    return removed;
  }

  addNext(pageList) {
    // A request for ONE page (right-click Scan, or Scan on a single entry) goes
    // ahead of everything except single-page requests made earlier. A request
    // for several pages (a folder) is a bulk request: its pages keep their
    // order but never block a single page requested afterwards, so rescanning
    // one page while a folder is scanning does not wait for the whole folder.
    const list = pageList.filter(page => page && page.id != null);
    const bulk = list.length > 1;
    let offset = 0;
    for (const page of list) {
      const id = String(page.id);
      // Existing single-page priority requests remain deduplicated.
      if (this._priorityPageIds.has(id)) continue;
      // Move an existing queue entry rather than adding a second copy. A page
      // that is already being scanned is queued again and scanned afterwards,
      // so an explicit request never disappears.
      this.queue = this.queue.filter(item => String(item.id) !== id);
      const singles = this.queue.filter(
        item => this._priorityPageIds.has(String(item.id))).length;
      this.queue.splice(singles + (bulk ? offset++ : 0), 0, page);
      if (!bulk) this._priorityPageIds.add(id);
    }
  }

  /**
   * Start scanning the pages in the queue. When the scan is complete, call
   * the scanComplete handler. Does nothing if a scan is already in progress.
   */
  async scan() {
    if (this._isScanning) {
      return;
    }

    this._isScanning = true;
    let result;
    try {
      result = await this._processScanQueue();
    } catch (error) {
      this._isManualScan = false;
      throw error;
    } finally {
      this._isScanning = false;
      if (this.currentPageId !== null) this._setCurrentPage(null);
    }
    const {majorChanges, scanCount} = result;

    if (this._scanCompleteHandler !== null) {
      this._scanCompleteHandler({
        majorChanges: majorChanges,
        scanCount: scanCount,
        isManualScan: this._isManualScan,
        completedPages: result.completedPages,
      });
    }
    this._isManualScan = false;
  }

  /**
   * Identical to the scan function, but when the scanComplete handler is called
   * the isManualScan property is set.
   */
  async manualScan() {
    this._isManualScan = true;
    await this.scan();
  }

  /**
   * Scan all pages in the queue. Pages added during the scan are scanned too.
   *
   * @returns {ScanResult} Result of the scan.
   */
  async _processScanQueue() {
    let majorChanges = 0;
    let scanCount = 0;
    const completedPages = [];

    while (this.queue.length > 0) {
      const page = this.queue.shift();
      this._priorityPageIds.delete(String(page.id));
      this._setCurrentPage(page.id);
      let majorChange;
      try {
        majorChange = await __.scanPage(page);
      } finally {
        this._setCurrentPage(null);
      }
      // A rejected, uncommitted capture is not a completed scan.
      // Keep previous snapshot/state and do not report misleading 0 changes.
      if (majorChange === null) {
        __.log(`Scan incomplete for "${page.title}"; existing snapshot preserved. Not counted as a completed scan.`);
      } else {
        if (majorChange) majorChanges++;
        scanCount++;
        completedPages.push({id: String(page.id), changed: Boolean(majorChange)});
        // 5.3.0.141: a manual scan counts as a check, so restart this page's
        // automatic-scan timer. Otherwise the autoscanner could scan (and
        // notify about) the same page again soon after the user just checked it.
        if (this._isManualScan) {
          try {
            const checked = await Page.load(page.id);
            if (checked) {
              checked.lastAutoscanTime = Date.now();
              await checked.save();
            }
          } catch (error) {
            console.error(`Could not restart the autoscan timer: ${error}`);
          }
        }
      }

      if (this.queue.length > 0) {
        await __.waitForMs(SCAN_IDLE_MS);
      }
    }
    return {majorChanges: majorChanges, scanCount: scanCount, completedPages};
  }
}
