import { defineBackground } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import { STORAGE_KEYS } from '../utils/constants';

export default defineBackground(() => {
  console.log('3024 监测助手: 后台脚本已启动', { id: browser.runtime.id });

  // 监听来自 content script 的消息
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'STATUS_UPDATE') {
      console.log('3024 监测助手 Background: 收到状态更新', message.found);
      // 存储状态
      storage.setItem(STORAGE_KEYS.FOUND_3024, message.found);
      // 广播给所有 popup
      browser.runtime.sendMessage({ type: 'STATUS_CHANGED', found: message.found }).catch(() => {
        // popup 可能没打开，忽略错误
      });
      sendResponse({ success: true });
    }
    return true;
  });
});
