export const TARGET_TEXT = "查看3024结果";

export const SCAN_INTERVAL_MS = 30_000;
export const MIN_SCAN_INTERVAL_MS = 600;
export const DEBOUNCED_SCAN_DELAY_MS = 200;
export const MIN_DEBOUNCED_SCAN_INTERVAL_MS = 2_000;

export const STORAGE_KEYS = {
  TAB_STATES: "local:tab_states",
} as const;

export const MESSAGE_TYPES = {
  GET_STATUS: "GET_STATUS",
  TRIGGER_SCAN: "TRIGGER_SCAN",
  CONTENT_STATUS: "CONTENT_STATUS",
  STATUS_CHANGED: "STATUS_CHANGED",
  GET_TAB_STATUS: "GET_TAB_STATUS",
} as const;

export interface TabState {
  found: boolean;
  nextScanAt: number | null;
  timestamp: number;
  updatedAt: number;
  url?: string;
}

export interface ContentStatusMessage {
  type: typeof MESSAGE_TYPES.CONTENT_STATUS;
  found: boolean;
  nextScanAt: number | null;
  timestamp: number;
  url?: string;
}

export interface StatusChangedMessage {
  type: typeof MESSAGE_TYPES.STATUS_CHANGED;
  tabId: number;
  found: boolean;
  nextScanAt: number | null;
  timestamp: number;
  url?: string;
}

export interface StatusResponse {
  found: boolean;
  nextScanAt: number | null;
  timestamp: number;
}

export const UI_CONSTANTS = {
  HIGHLIGHT_STYLE:
    "border: 4px solid #f56c6c; box-shadow: 0 0 10px rgba(245, 108, 108, 0.5); z-index: 9999; border-radius: 4px;",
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
  `,
};
