import { defineBackground } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import { MESSAGE_TYPES, tabStatusKey } from '../utils/constants';

export default defineBackground(() => {
  console.log('3024 监测助手: 后台脚本已启动', { id: browser.runtime.id });

  // 监听来自 content script / popup 的消息
  browser.runtime.onMessage.addListener((message: any, sender, sendResponse): true => {
    if (message.type === MESSAGE_TYPES.STATUS_UPDATE) {
      const found = !!message.found;
      const tabId = sender.tab?.id;
      console.log('3024 监测助手 Background: 收到状态更新', { tabId, found });
      if (tabId != null) {
        // 状态按标签页持久化，避免跨标签页串扰
        storage.setItem(tabStatusKey(tabId), found);
      }
      // 广播给 popup（携带 tabId，popup 只采纳当前激活标签页的状态）
      browser.runtime.sendMessage({ type: MESSAGE_TYPES.STATUS_CHANGED, found, tabId }).catch(() => {
        // popup 可能没打开，忽略错误
      });
      sendResponse({ success: true });
      return true;
    }


    if (message.type === MESSAGE_TYPES.GET_TAB_STATUS) {
      const tabId = message.tabId;
      if (typeof tabId !== 'number') {
        sendResponse({ found: false });
        return true;
      }
      // 异步读取该标签页的持久化状态
      storage.getItem<boolean>(tabStatusKey(tabId)).then((found) => {
        sendResponse({ found: !!found });
      });
      return true; // 保持消息通道开放以异步响应
    }

    return true;
  });

  // 标签页关闭时清理其持久化状态
  browser.tabs.onRemoved.addListener((tabId) => {
    storage.removeItem(tabStatusKey(tabId));
  });
});
