export const TARGET_TEXT = "查看3024结果";

const TAB_STATUS_PREFIX = "local:tab_status_";

export const STORAGE_KEYS = {
  FOUND_3024: "local:found_3024" as const,
  tabStatus(tabId: number): `local:${string}` {
    return `${TAB_STATUS_PREFIX}${tabId}` as `local:${string}`;
  },
  TAB_STATUS_PREFIX,
};

export const MESSAGE_TYPES = {
  GET_STATUS: "GET_STATUS",
  TRIGGER_SCAN: "TRIGGER_SCAN",
  STATUS_UPDATE: "STATUS_UPDATE",
  STATUS_CHANGED: "STATUS_CHANGED",
  GET_TAB_STATUS: "GET_TAB_STATUS",
  GET_TAB_ID: "GET_TAB_ID",
  SET_TAB_ID: "SET_TAB_ID",
  TAB_REMOVED: "TAB_REMOVED",
} as const;

export const SCAN_CONSTANTS = {
  COUNTDOWN_SECONDS: 30,
  SCAN_INTERVAL_MS: 30000,
  MIN_SCAN_INTERVAL_MS: 600,
  DEBOUNCE_DELAY_MS: 500,
  MIN_DEBOUNCED_SCAN_INTERVAL_MS: 2000,
  TRIGGER_RESPONSE_DELAY_MS: 150,
  INITIAL_SCAN_DELAY_MS: 800,
  RETRY_DELAY_MS: 500,
  MAX_RETRIES: 3,
} as const;

export const UI_CONSTANTS = {
  HIGHLIGHT_STYLE: "border: 4px solid #f56c6c; box-shadow: 0 0 10px rgba(245, 108, 108, 0.5); z-index: 9999; border-radius: 4px;",
  LABEL_STYLE: `
    position: absolute;
    top: -30px;
    left: 0;
    background: #f56c6c;
    color: white;
    padding: 4px 8px;
    border-radius: 4px;
    font-size: 12px;
    font-family: sans-serif;
    font-weight: bold;
    z-index: 10000;
    pointer-events: none;
    box-shadow: 0 2px 4px rgba(0,0,0,0.2);
    white-space: nowrap;
  `
};
