export const TARGET_TEXT = "查看3024结果";

// 自动扫描周期（秒）。倒计时与内容脚本的重扫间隔统一使用该常量，确保二者生命周期一致。
export const SCAN_INTERVAL_SECONDS = 30;
export const SCAN_INTERVAL_MS = SCAN_INTERVAL_SECONDS * 1000;

// 固定的消息通信协议：所有跨上下文消息类型集中定义，避免字符串散落导致协议漂移。
export const MESSAGE_TYPES = {
  GET_STATUS: "GET_STATUS", // popup -> content：仅查询状态，不强制扫描
  TRIGGER_SCAN: "TRIGGER_SCAN", // popup -> content：强制立即扫描并返回结果
  STATUS_UPDATE: "STATUS_UPDATE", // content -> background：上报状态变化
  STATUS_CHANGED: "STATUS_CHANGED", // background -> popup：广播状态变化（携带 tabId）
} as const;

export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

// 内容脚本回给 popup 的统一状态负载。
export interface StatusPayload {
  found: boolean;
  // 距离下次自动扫描的剩余秒数；已找到或无待扫描时为 null。
  nextScanInSeconds: number | null;
}

// 状态持久化方式：按 tabId 分键存储，避免多标签页写入同一全局键互相覆盖。
export const STORAGE_KEYS = {
  // 每个标签页状态键前缀，实际键为 `${TAB_STATUS_PREFIX}${tabId}`。
  TAB_STATUS_PREFIX: "local:found_3024:",
} as const;

export function tabStatusKey(tabId: number): `local:${string}` {
  return `${STORAGE_KEYS.TAB_STATUS_PREFIX}${tabId}` as `local:${string}`;
}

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
  `,
};
