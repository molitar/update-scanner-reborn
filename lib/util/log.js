/**
 * Super-thin wrapper around console.log, to aid unit testing.
 * While a page is being scanned, every line is also kept in a scan log that is
 * saved with the page, so a scan can be explained afterwards.
 *
 * @param {string} message - Message to log.
 */
let trace = null;
let traceStarted = 0;
const MAX_TRACE_LINES = 600;

export function log(message) {
  console.log(message);
  if (trace && trace.length < MAX_TRACE_LINES) {
    const t = ((Date.now() - traceStarted) / 1000).toFixed(1).padStart(6);
    trace.push(`+${t}s ${String(message).slice(0, 600)}`);
  }
}

/** Start keeping a scan log. */
export function startScanTrace() {
  trace = [];
  traceStarted = Date.now();
}

/** @returns {boolean} True while a scan log is being kept. */
export function scanTraceActive() {
  return trace !== null;
}

/**
 * Stop keeping the scan log.
 * @returns {string[]} Lines logged since startScanTrace.
 */
export function endScanTrace() {
  const lines = trace || [];
  trace = null;
  return lines;
}
