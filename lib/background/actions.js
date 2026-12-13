export const backgroundActionEnum = {
  SCAN_ALL: 'scan-all',
  SCAN_ITEM: 'scan-item',
  STOP_SCANS: 'stop-all-scans',
  RESUME_SCANS: 'resume-scans',
};

// storage.local key: timed (automatic) scans are paused while this is true.
export const SCANS_PAUSED_KEY = 'ursScansPaused';
