import { defineBackground } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import {
  MESSAGE_TYPES,
  STORAGE_KEYS,
  type TabState,
  type StatusChangedMessage,
} from '../utils/constants';

type TabStateMap = Record<string, TabState>;

const DEFAULT_STATE: TabState = {
  found: false,
  nextScanAt: null,
  timestamp: 0,
  updatedAt: 0,
};

async function loadStates(): Promise<TabStateMap> {
  try {
    const raw = await storage.getItem<TabStateMap>(STORAGE_KEYS.TAB_STATES);
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    console.warn('3024 监测助手 Background: 读取持久化状态失败', e);
    return {};
  }
}

async function saveStates(states: TabStateMap) {
  try {
    await storage.setItem(STORAGE_KEYS.TAB_STATES, states);
  } catch (e) {
    console.warn('3024 监测助手 Background: 写入持久化状态失败', e);
  }
}

async function writeTabState(tabId: number, state: TabState) {
  const states = await loadStates();
  states[String(tabId)] = state;
  await saveStates(states);
}

async function getTabState(tabId: number): Promise<TabState> {
  const states = await loadStates();
  return states[String(tabId)] || { ...DEFAULT_STATE };
}

async function removeTabState(tabId: number) {
  const states = await loadStates();
  if (states[String(tabId)]) {
    delete states[String(tabId)];
    await saveStates(states);
  }
}

async function applyContentStatus(
  tabId: number,
  patch: { found: boolean; nextScanAt: number | null; timestamp: number },
  url?: string
): Promise<TabState> {
  const states = await loadStates();
  const key = String(tabId);
  const previous = states[key] || { ...DEFAULT_STATE };

  // 若 content 上报的 URL 与已记录的 URL 不同，说明是同 tab 新页面：
  // 旧页面的 found=true 不应延续到新页面，直接用新上报值覆盖。
  const next: TabState = {
    found: !!patch.found,
    nextScanAt: patch.nextScanAt,
    timestamp: patch.timestamp,
    updatedAt: Date.now(),
    url: url ?? previous.url,
  };
  states[key] = next;
  await saveStates(states);
  return next;
}

async function resetTabStateForNewUrl(tabId: number, newUrl: string) {
  const states = await loadStates();
  const key = String(tabId);
  const previous = states[key];

  // 仅当 URL 确实发生跨文档变化时才失效缓存，避免 hash 变化等无意义抖动
  if (previous && previous.url === newUrl) {
    return;
  }

  const reset: TabState = {
    found: false,
    nextScanAt: null,
    timestamp: Date.now(),
    updatedAt: Date.now(),
    url: newUrl,
  };
  states[key] = reset;
  await saveStates(states);

  const message: StatusChangedMessage = {
    type: MESSAGE_TYPES.STATUS_CHANGED,
    tabId,
    found: false,
    nextScanAt: null,
    timestamp: reset.timestamp,
  };
  browser.runtime.sendMessage(message).catch(() => {});
}

function broadcastStatusChanged(tabId: number, state: TabState) {
  const message: StatusChangedMessage = {
    type: MESSAGE_TYPES.STATUS_CHANGED,
    tabId,
    found: state.found,
    nextScanAt: state.nextScanAt,
    timestamp: state.timestamp,
    url: state.url,
  };
  browser.runtime.sendMessage(message).catch(() => {
    // popup 可能未打开，忽略
  });
}

function isHttpLikeUrl(url?: string | null): boolean {
  if (!url) return false;
  return (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('file://') ||
    url.startsWith('ftp://')
  );
}

export default defineBackground(() => {
  console.log('3024 监测助手: 后台脚本已启动', { id: browser.runtime.id });

  browser.runtime.onMessage.addListener((message: any, sender, sendResponse): true => {
    if (!message || typeof message !== 'object') {
      return true;
    }

    if (message.type === MESSAGE_TYPES.CONTENT_STATUS) {
      const tabId = sender.tab?.id;
      if (typeof tabId !== 'number') {
        sendResponse({ success: false });
        return true;
      }
      const { found, nextScanAt, timestamp, url: reportedUrl } = message as {
        found: boolean;
        nextScanAt: number | null;
        timestamp: number;
        url?: string;
      };
      // content 侧感知到的 url 更权威（尤其是 SPA 路由变化时 tabs.onUpdated 不触发）
      const effectiveUrl = reportedUrl || sender.tab?.url;
      applyContentStatus(
        tabId,
        { found: !!found, nextScanAt, timestamp },
        effectiveUrl
      )
        .then((state) => {
          broadcastStatusChanged(tabId, state);
          sendResponse({ success: true });
        })
        .catch((e) => {
          console.error('3024 监测助手 Background: 更新状态失败', e);
          sendResponse({ success: false });
        });
      return true;
    }

    if (message.type === MESSAGE_TYPES.GET_TAB_STATUS) {
      const tabId = message.tabId;
      if (typeof tabId !== 'number') {
        sendResponse({ ...DEFAULT_STATE });
        return true;
      }
      getTabState(tabId)
        .then((state) => sendResponse(state))
        .catch(() => sendResponse({ ...DEFAULT_STATE }));
      return true;
    }

    return true;
  });

  // 同 tab 跨文档导航：URL 变化时立即让旧缓存失效，避免 popup 先显示旧结果
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url) {
      const newUrl = changeInfo.url;
      if (!isHttpLikeUrl(newUrl)) {
        // 进入受限页面：直接清理该 tab 的状态
        writeTabState(tabId, {
          ...DEFAULT_STATE,
          url: newUrl,
          updatedAt: Date.now(),
        }).catch(() => {});
        broadcastStatusChanged(tabId, {
          ...DEFAULT_STATE,
          url: newUrl,
        });
        return;
      }
      resetTabStateForNewUrl(tabId, newUrl).catch((e) => {
        console.warn('3024 监测助手 Background: URL 变更重置失败', e);
      });
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    removeTabState(tabId).catch(() => {});
  });

  browser.tabs.onReplaced?.addListener((_addedTabId, removedTabId) => {
    removeTabState(removedTabId).catch(() => {});
  });
});
