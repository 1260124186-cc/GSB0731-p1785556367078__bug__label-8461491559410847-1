export const TARGET_TEXT = "查看3024结果";
export const STORAGE_KEYS = {
  FOUND_3024: "local:found_3024",
};

// 固定消息通信协议
export const MESSAGE_TYPES = {
  GET_STATUS: 'GET_STATUS',           // popup -> content：查询当前状态
  TRIGGER_SCAN: 'TRIGGER_SCAN',       // popup -> content：强制扫描并返回结果
  STATUS_UPDATE: 'STATUS_UPDATE',     // content -> background：上报状态变化
  STATUS_CHANGED: 'STATUS_CHANGED',   // background -> popup：广播状态变化（带 tabId）
  GET_TAB_STATUS: 'GET_TAB_STATUS',   // popup -> background：查询指定标签页持久化状态
} as const;

// 状态按标签页持久化（session 级，浏览器关闭即清除）
export const tabStatusKey = (tabId: number) =>
  `session:found_3024_tab_${tabId}` as `session:found_3024_tab_${number}`;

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
