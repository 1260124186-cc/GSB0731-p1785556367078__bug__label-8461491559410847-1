import { defineBackground } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import { STORAGE_KEYS, MESSAGE_TYPES } from '../utils/constants';

interface RuntimeMessage {
  type: string;
  found?: boolean;
  tabId?: number;
}

export default defineBackground(() => {
  console.log('3024 监测助手: 后台脚本已启动', { id: browser.runtime.id });

  // Per-tab serialized operation queue: ensures cleanup and writeback never race
  const tabOpQueues = new Map<number, Promise<void>>();

  function enqueueTabOp(tabId: number, task: () => Promise<void>): Promise<void> {
    const prev = tabOpQueues.get(tabId) ?? Promise.resolve();
    const next = prev
      .then(task)
      .catch((e) => {
        console.error('3024 监测助手 Background: 标签操作失败', { tabId, error: e });
      })
      .finally(() => {
        if (tabOpQueues.get(tabId) === next) {
          tabOpQueues.delete(tabId);
        }
      });
    tabOpQueues.set(tabId, next);
    return next;
  }

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const msg = message as RuntimeMessage;

    if (msg.type === MESSAGE_TYPES.GET_TAB_ID) {
      const tabId = sender.tab?.id ?? null;
      sendResponse({ tabId });
      return true;
    }

    if (msg.type === MESSAGE_TYPES.STATUS_UPDATE) {
      const tabId = msg.tabId ?? sender.tab?.id ?? null;
      const found = !!msg.found;

      if (tabId != null) {
        enqueueTabOp(tabId, async () => {
          await storage.setItem(STORAGE_KEYS.tabStatus(tabId), found);
          await storage.setItem(STORAGE_KEYS.FOUND_3024, found);
        });
      } else {
        storage.setItem(STORAGE_KEYS.FOUND_3024, found).catch((e) => {
          console.error('3024 监测助手 Background: 写入全局状态失败', e);
        });
      }

      browser.runtime
        .sendMessage({
          type: MESSAGE_TYPES.STATUS_CHANGED,
          found,
          tabId,
        })
        .catch(() => {
          // popup may not be open; ignore
        });

      sendResponse({ success: true });
      return true;
    }

    if (msg.type === MESSAGE_TYPES.GET_TAB_STATUS) {
      const tabId = msg.tabId;
      if (typeof tabId === 'number') {
        storage
          .getItem<boolean>(STORAGE_KEYS.tabStatus(tabId))
          .then((val) => {
            sendResponse({ found: !!val, tabId });
          })
          .catch(() => {
            sendResponse({ found: false, tabId });
          });
        return true;
      }
      sendResponse({ found: false, tabId: null });
      return true;
    }

    return true;
  });

  function cleanupTab(tabId: number) {
    enqueueTabOp(tabId, async () => {
      await storage.removeItem(STORAGE_KEYS.tabStatus(tabId));
    });
  }

  browser.tabs.onRemoved.addListener((tabId) => {
    cleanupTab(tabId);
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading') {
      cleanupTab(tabId);
    }
  });
});
