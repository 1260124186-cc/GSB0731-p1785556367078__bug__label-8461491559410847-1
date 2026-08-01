import { defineBackground } from 'wxt/sandbox';
import { MESSAGE_TYPES } from '../utils/constants';
import { writeTabStatus, clearTabStatus } from '../utils/tab-status';

export default defineBackground(() => {
  console.log('3024 监测助手: 后台脚本已启动', { id: browser.runtime.id });

  // 监听来自 content script 的状态上报。
  browser.runtime.onMessage.addListener((message: any, sender, sendResponse) => {
    if (message?.type === MESSAGE_TYPES.STATUS_UPDATE) {
      const tabId = sender.tab?.id;
      console.log('3024 监测助手 Background: 收到状态更新', { found: message.found, tabId });

      if (typeof tabId === 'number') {
        // 状态持久化方式：按 tabId 分键存储，避免多标签页互相覆盖，
        // 切换标签页后仍能读回该标签页自己的结果。
        writeTabStatus(tabId, message.found).catch(() => {});

        // 广播时携带 tabId 与剩余倒计时，popup 只接受当前标签页的更新，保证状态同步不串台。
        browser.runtime
          .sendMessage({
            type: MESSAGE_TYPES.STATUS_CHANGED,
            found: message.found,
            tabId,
            nextScanInSeconds: message.nextScanInSeconds ?? null,
          })
          .catch(() => {
            // popup 未打开时忽略。
          });
      }

      sendResponse({ success: true });
    }
    return true;
  });

  // 标签页关闭时清理其持久化状态，避免存储无限增长。
  browser.tabs.onRemoved.addListener((tabId) => {
    clearTabStatus(tabId).catch(() => {});
  });
});
