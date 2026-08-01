import { defineContentScript } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import { TARGET_TEXT, STORAGE_KEYS, UI_CONSTANTS, MESSAGE_TYPES, SCAN_CONSTANTS } from '../utils/constants';

interface ContentMessage {
  type: string;
  found?: boolean;
  tabId?: number;
}

interface TabIdResponse {
  tabId: number | null;
}

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    console.log('3024 监测助手: 内容脚本已加载');

    let currentStatus = false;
    let currentTabId: number | null = null;
    let checkInterval: ReturnType<typeof setInterval> | null = null;
    let isScanning = false;
    let pendingScan = false;
    let lastScanTime = 0;

    // ---- Serialized state writeback queue ----
    let stateWriteChain: Promise<void> = Promise.resolve();

    function enqueueStateWrite(task: () => Promise<void>): Promise<void> {
      stateWriteChain = stateWriteChain.then(task).catch((e) => {
        console.error('3024 监测助手: 状态写入队列任务失败', e);
      });
      return stateWriteChain;
    }

    function getTabStorageKey(): `local:${string}` | null {
      if (currentTabId == null) return null;
      return STORAGE_KEYS.tabStatus(currentTabId);
    }

    async function initTabId(): Promise<number | null> {
      if (currentTabId != null) return currentTabId;
      try {
        const response = (await browser.runtime.sendMessage({
          type: MESSAGE_TYPES.GET_TAB_ID,
        })) as TabIdResponse;
        if (response && typeof response.tabId === 'number') {
          currentTabId = response.tabId;
        }
      } catch {
        // background may not be ready
      }
      return currentTabId;
    }

    browser.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
      const msg = message as ContentMessage;

      if (msg.type === MESSAGE_TYPES.SET_TAB_ID) {
        if (typeof msg.tabId === 'number') {
          currentTabId = msg.tabId;
        }
        sendResponse({ success: true });
        return true;
      }

      if (msg.type === MESSAGE_TYPES.GET_STATUS) {
        const validCount = pruneStaleHighlights();
        const actualStatus = validCount > 0;
        if (actualStatus !== currentStatus) {
          updateStatus(actualStatus);
        }
        sendResponse({ found: currentStatus, tabId: currentTabId });
        return true;
      }

      if (msg.type === MESSAGE_TYPES.TRIGGER_SCAN) {
        if (typeof msg.tabId === 'number') {
          currentTabId = msg.tabId;
        }
        runScan({ force: true, sendResponse });
        return true;
      }

      return true;
    });

    function updateStatus(found: boolean) {
      const wasChanged = currentStatus !== found;
      currentStatus = found;

      enqueueStateWrite(async () => {
        const tabKey = getTabStorageKey();
        if (tabKey) {
          try {
            await storage.setItem(tabKey, found);
          } catch (e) {
            console.error('3024 监测助手: 写入标签存储失败', e);
          }
        }

        try {
          await storage.setItem(STORAGE_KEYS.FOUND_3024, found);
        } catch (e) {
          console.error('3024 监测助手: 写入全局存储失败', e);
        }
      });

      if (wasChanged) {
        console.log('3024 监测助手: 状态变更', { found, tabId: currentTabId });
        enqueueStateWrite(async () => {
          try {
            await browser.runtime.sendMessage({
              type: MESSAGE_TYPES.STATUS_UPDATE,
              found,
              tabId: currentTabId,
            });
          } catch {
            // background may not be ready
          }
        });
      }
    }

    function highlightElement(element: HTMLElement) {
      if (element.dataset.monitor3024 === 'true') return;

      element.style.cssText += UI_CONSTANTS.HIGHLIGHT_STYLE;
      element.dataset.monitor3024 = 'true';

      const label = document.createElement('div');
      label.innerText = '已点击3024';
      label.style.cssText = UI_CONSTANTS.LABEL_STYLE;
      label.dataset.monitor3024Label = 'true';

      const style = window.getComputedStyle(element);
      if (style.position === 'static') {
        element.style.position = 'relative';
      }
      element.appendChild(label);
    }

    function removeHighlightFromElement(el: HTMLElement) {
      el.style.border = '';
      el.style.boxShadow = '';
      el.style.zIndex = '';
      el.style.borderRadius = '';
      delete el.dataset.monitor3024;
      const label = el.querySelector<HTMLElement>('[data-monitor3024-label="true"]');
      if (label) label.remove();
    }

    function clearAllHighlights() {
      const marked = document.querySelectorAll<HTMLElement>('[data-monitor3024="true"]');
      marked.forEach((el) => removeHighlightFromElement(el));
      const labels = document.querySelectorAll<HTMLElement>('[data-monitor3024-label="true"]');
      labels.forEach((el) => el.remove());
    }

    function elementContainsTarget(element: HTMLElement): boolean {
      const text = element.textContent || '';
      return text.includes(TARGET_TEXT);
    }

    function isElementActuallyVisible(element: HTMLElement): boolean {
      if (!element.isConnected) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      return true;
    }

    function pruneStaleHighlights(): number {
      const marked = document.querySelectorAll<HTMLElement>('[data-monitor3024="true"]');
      let validCount = 0;

      marked.forEach((el) => {
        const stillValid =
          el.isConnected &&
          isElementActuallyVisible(el) &&
          elementContainsTarget(el);

        if (!stillValid) {
          removeHighlightFromElement(el);
        } else {
          validCount++;
        }
      });

      const orphanLabels = document.querySelectorAll<HTMLElement>(
        '[data-monitor3024-label="true"]',
      );
      orphanLabels.forEach((label) => {
        const parent = label.parentElement;
        if (!parent || parent.dataset.monitor3024 !== 'true') {
          label.remove();
        }
      });

      return validCount;
    }

    interface ScanOptions {
      force?: boolean;
      sendResponse?: (response: unknown) => void;
    }

    function runScan(options: ScanOptions = {}) {
      const { force = false, sendResponse } = options;

      if (!document.body) {
        sendResponse?.({ found: false, tabId: currentTabId });
        return;
      }

      if (!force) {
        const now = Date.now();
        if (now - lastScanTime < SCAN_CONSTANTS.MIN_SCAN_INTERVAL_MS) {
          sendResponse?.({ found: currentStatus, tabId: currentTabId });
          return;
        }
      }

      if (isScanning) {
        pendingScan = true;
        if (sendResponse) {
          const checkPending = () => {
            if (!isScanning) {
              sendResponse({ found: currentStatus, tabId: currentTabId });
            } else {
              setTimeout(checkPending, 50);
            }
          };
          setTimeout(checkPending, 50);
        }
        return;
      }

      isScanning = true;
      lastScanTime = Date.now();

      try {
        // Step 1: Prune stale highlights — elements that no longer contain target text
        const validMarkedCount = pruneStaleHighlights();

        // Step 2: Search for new matches
        let found = false;
        let markedCount = 0;

        const walker = document.createTreeWalker(
          document.body,
          NodeFilter.SHOW_TEXT,
          {
            acceptNode: (node) => {
              if (node.textContent && node.textContent.includes(TARGET_TEXT)) {
                return NodeFilter.FILTER_ACCEPT;
              }
              return NodeFilter.FILTER_REJECT;
            },
          },
        );

        const processedElements = new Set<HTMLElement>();

        let textNode;
        while ((textNode = walker.nextNode())) {
          if (textNode.parentElement) {
            const element = textNode.parentElement;
            if (
              element instanceof HTMLElement &&
              element.dataset.monitor3024 !== 'true' &&
              !processedElements.has(element)
            ) {
              const hasDirectText = Array.from(element.childNodes).some(
                (node) =>
                  node.nodeType === Node.TEXT_NODE &&
                  node.textContent &&
                  node.textContent.includes(TARGET_TEXT),
              );

              const isParentOfMarked = element.querySelector('[data-monitor3024="true"]');

              if (hasDirectText && !isParentOfMarked && isElementActuallyVisible(element)) {
                highlightElement(element);
                processedElements.add(element);
                found = true;
                markedCount++;
              }
            }
          }
        }

        const allElements = document.querySelectorAll('*');
        for (const element of allElements) {
          if (
            element instanceof HTMLElement &&
            element.dataset.monitor3024 !== 'true'
          ) {
            const text = (element.textContent || element.innerText || '').trim();
            if (text && text.includes(TARGET_TEXT)) {
              const hasDirectText = Array.from(element.childNodes).some(
                (node) =>
                  node.nodeType === Node.TEXT_NODE &&
                  node.textContent &&
                  node.textContent.includes(TARGET_TEXT),
              );

              const isParentOfMarked = element.querySelector('[data-monitor3024="true"]');

              const isInteractiveElement = [
                'BUTTON', 'A', 'INPUT', 'LABEL', 'SPAN', 'DIV', 'P', 'LI', 'TD', 'TH',
              ].includes(element.tagName);

              if (
                (isInteractiveElement || hasDirectText || element.children.length === 0) &&
                !isParentOfMarked &&
                isElementActuallyVisible(element)
              ) {
                highlightElement(element);
                found = true;
                markedCount++;
              }
            }
          }
        }

        // Step 3: Determine final status using pruned valid marks + newly found
        const actualFound = found || validMarkedCount > 0;

        if (actualFound) {
          if (markedCount > 0) {
            console.log(`3024 监测助手: 本次新标记 ${markedCount} 个元素，有效标记共 ${validMarkedCount + markedCount} 个`);
          }
          if (checkInterval) {
            clearInterval(checkInterval);
            checkInterval = null;
          }
          if (!currentStatus) {
            updateStatus(true);
          }
        } else {
          if (currentStatus) {
            console.log('3024 监测助手: 目标已全部消失，清理高亮并恢复监测');
            clearAllHighlights();
            updateStatus(false);
          }
          if (!checkInterval) {
            checkInterval = setInterval(() => {
              runScan();
            }, SCAN_CONSTANTS.SCAN_INTERVAL_MS);
          }
        }

        if (sendResponse) {
          setTimeout(() => {
            sendResponse({ found: currentStatus, tabId: currentTabId });
          }, SCAN_CONSTANTS.TRIGGER_RESPONSE_DELAY_MS);
        }
      } catch (e) {
        console.error('3024 监测助手: 扫描出错', e);
        sendResponse?.({ found: currentStatus, tabId: currentTabId });
      } finally {
        isScanning = false;
        if (pendingScan) {
          pendingScan = false;
          setTimeout(() => runScan({ force: true }), 100);
        }
      }
    }

    // ---- Debounced scan: proper trailing-edge debounce, never drops ----
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastDebouncedScanTime = 0;

    function debouncedScan() {
      const now = Date.now();
      const elapsed = now - lastDebouncedScanTime;

      if (elapsed >= SCAN_CONSTANTS.MIN_DEBOUNCED_SCAN_INTERVAL_MS) {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          lastDebouncedScanTime = Date.now();
          runScan();
        }, SCAN_CONSTANTS.DEBOUNCE_DELAY_MS);
      } else {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        const wait = SCAN_CONSTANTS.MIN_DEBOUNCED_SCAN_INTERVAL_MS - elapsed;
        debounceTimer = setTimeout(() => {
          lastDebouncedScanTime = Date.now();
          runScan();
        }, Math.max(wait, SCAN_CONSTANTS.DEBOUNCE_DELAY_MS));
      }
    }

    function safeObserve(target: Node, options: MutationObserverInit): boolean {
      try {
        observer.observe(target, options);
        return true;
      } catch (e) {
        console.error('3024 监测助手: MutationObserver 观察失败', { target: target.nodeName, error: e });
        try {
          observer.observe(target, { childList: true, subtree: true });
          return true;
        } catch (e2) {
          console.error('3024 监测助手: 降级观察也失败', e2);
          return false;
        }
      }
    }

    function shouldTriggerScan(mutation: MutationRecord): boolean {
      if (mutation.addedNodes.length > 0) {
        for (let i = 0; i < mutation.addedNodes.length; i++) {
          const node = mutation.addedNodes[i];
          if (
            node.nodeType === Node.TEXT_NODE ||
            (node.nodeType === Node.ELEMENT_NODE && (node as Element).textContent)
          ) {
            return true;
          }
        }
      }
      if (mutation.type === 'characterData') {
        return true;
      }
      if (mutation.removedNodes.length > 0) {
        for (let i = 0; i < mutation.removedNodes.length; i++) {
          const node = mutation.removedNodes[i];
          if (
            node.nodeType === Node.ELEMENT_NODE &&
            (node as Element).hasAttribute?.('data-monitor3024')
          ) {
            return true;
          }
        }
      }
      return false;
    }

    const observer = new MutationObserver((mutations) => {
      try {
        let shouldScan = false;
        let relevantMutations = 0;

        for (const mutation of mutations) {
          try {
            if (shouldTriggerScan(mutation)) {
              relevantMutations++;
              shouldScan = true;
              if (relevantMutations > 3) break;
            }
          } catch (e) {
            console.warn('3024 监测助手: 处理 mutation 出错', e);
          }
        }

        if (shouldScan) {
          debouncedScan();
        }
      } catch (e) {
        console.error('3024 监测助手: MutationObserver 回调出错', e);
        try {
          observer.disconnect();
          if (document.body) {
            safeObserve(document.body, {
              childList: true,
              subtree: true,
              characterData: true,
            });
          }
        } catch (e2) {
          console.error('3024 监测助手: 重新初始化 observer 失败', e2);
        }
      }
    });

    function startObserving() {
      if (document.body) {
        const ok = safeObserve(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        if (!ok) {
          console.warn('3024 监测助手: 无法观察 body，启用轮询兜底');
          setInterval(() => {
            try {
              runScan();
            } catch (e) {
              console.error('3024 监测助手: 轮询出错', e);
            }
          }, 5000);
        }
      }
    }

    // ---- SPA navigation detection ----
    let lastUrl = location.href;
    function onUrlChange() {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        console.log('3024 监测助手: 检测到SPA导航', lastUrl);
        clearAllHighlights();
        if (checkInterval) {
          clearInterval(checkInterval);
          checkInterval = null;
        }
        if (currentStatus) {
          updateStatus(false);
        }
        setTimeout(() => runScan({ force: true }), 300);
        setTimeout(() => runScan({ force: true }), 1000);
      }
    }

    function hookHistoryMethod(method: 'pushState' | 'replaceState') {
      const original = (history as any)[method] as (...args: unknown[]) => unknown;
      (history as any)[method] = function (...args: unknown[]) {
        const result = original.apply(this, args);
        setTimeout(onUrlChange, 0);
        return result;
      };
    }

    hookHistoryMethod('pushState');
    hookHistoryMethod('replaceState');
    window.addEventListener('popstate', onUrlChange);

    // ---- Initialization ----
    async function init() {
      await initTabId();

      if (document.body) {
        startObserving();
        runScan();
      } else {
        const bodyObserver = new MutationObserver(() => {
          if (document.body) {
            startObserving();
            runScan();
            bodyObserver.disconnect();
          }
        });
        bodyObserver.observe(document.documentElement, { childList: true, subtree: true });
      }

      if (document.readyState !== 'complete') {
        window.addEventListener('load', () => runScan(), { once: true });
      }

      setTimeout(() => runScan(), SCAN_CONSTANTS.INITIAL_SCAN_DELAY_MS);
    }

    init();
  },
});
