import { defineContentScript } from 'wxt/sandbox';
import {
  TARGET_TEXT,
  UI_CONSTANTS,
  MESSAGE_TYPES,
  SCAN_INTERVAL_MS,
  MIN_SCAN_INTERVAL_MS,
  DEBOUNCED_SCAN_DELAY_MS,
  MIN_DEBOUNCED_SCAN_INTERVAL_MS,
  type ContentStatusMessage,
  type StatusResponse,
} from '../utils/constants';

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    console.log('3024 监测助手: 内容脚本已加载', location.href);

    let currentStatus = false;
    let scanTimeout: ReturnType<typeof setTimeout> | null = null;
    let nextScanAt: number | null = null;
    let lastScanTime = 0;
    let observer: MutationObserver | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastDebouncedScanTime = 0;
    let isScanning = false;
    let started = false;
    // 记录"上一次已成功上报给 background 的 (url, found)"，用于幂等去重
    let lastReportedUrl: string | null = null;
    let lastReportedFound: boolean | null = null;

    function clearScanSchedule() {
      if (scanTimeout) {
        clearTimeout(scanTimeout);
        scanTimeout = null;
      }
      nextScanAt = null;
    }

    function scheduleNextScan() {
      clearScanSchedule();
      nextScanAt = Date.now() + SCAN_INTERVAL_MS;
      scanTimeout = setTimeout(() => {
        scanForText(true);
      }, SCAN_INTERVAL_MS);
    }

    function reportStatus(found: boolean, force = false) {
      const url = location.href;
      // 幂等去重：相同 url + 相同 found 且未强制时，不重复发送
      if (
        !force &&
        lastReportedUrl === url &&
        lastReportedFound === found
      ) {
        // 即使不重复发送，也要同步本地 currentStatus
        currentStatus = found;
        return;
      }
      currentStatus = found;
      lastReportedUrl = url;
      lastReportedFound = found;
      const payload: ContentStatusMessage = {
        type: MESSAGE_TYPES.CONTENT_STATUS,
        found,
        nextScanAt: found ? null : nextScanAt,
        timestamp: Date.now(),
        url,
      };
      try {
        browser.runtime.sendMessage(payload).catch(() => {});
      } catch (e) {
        // background 可能尚未就绪，忽略
      }
    }

    function isRestrictedPage() {
      const url = location.href;
      return (
        url.startsWith('chrome://') ||
        url.startsWith('chrome-extension://') ||
        url.startsWith('edge://') ||
        url.startsWith('about:')
      );
    }

    function resetForNewDocument() {
      currentStatus = false;
      lastScanTime = 0;
      lastDebouncedScanTime = 0;
      lastReportedUrl = null;
      lastReportedFound = null;
      clearScanSchedule();
    }

    function highlightElement(element: HTMLElement) {
      if (element.dataset.monitor3024 === 'true') return;

      if (!element.dataset.monitor3024PrevStyle) {
        element.dataset.monitor3024PrevStyle = element.style.cssText;
      }
      element.style.cssText += UI_CONSTANTS.HIGHLIGHT_STYLE;

      const computed = window.getComputedStyle(element);
      if (computed.position === 'static') {
        element.style.position = 'relative';
      }

      element.dataset.monitor3024 = 'true';

      const label = document.createElement('div');
      label.className = 'monitor3024-label';
      label.innerText = '已点击3024';
      label.style.cssText = UI_CONSTANTS.LABEL_STYLE;
      element.appendChild(label);
    }

    function unhighlightElement(element: HTMLElement) {
      if (element.dataset.monitor3024 !== 'true') return;

      const label = element.querySelector('.monitor3024-label');
      if (label && label.parentNode) {
        label.parentNode.removeChild(label);
      }

      const prev = element.dataset.monitor3024PrevStyle;
      if (typeof prev === 'string') {
        element.style.cssText = prev;
        delete element.dataset.monitor3024PrevStyle;
      } else {
        element.style.cssText = '';
      }
      delete element.dataset.monitor3024;
    }

    function clearAllMarkers() {
      const marked = Array.from(
        document.querySelectorAll<HTMLElement>('[data-monitor3024="true"]')
      );
      for (const el of marked) {
        unhighlightElement(el);
      }
    }

    function containsTargetText(element: Element): boolean {
      const text = element.textContent || '';
      return text.includes(TARGET_TEXT);
    }

    function hasDirectTargetText(element: Element): boolean {
      return Array.from(element.childNodes).some((node) => {
        return (
          node.nodeType === Node.TEXT_NODE &&
          typeof node.textContent === 'string' &&
          node.textContent.includes(TARGET_TEXT)
        );
      });
    }

    function markMatchingElements(): number {
      let markedCount = 0;

      try {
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
          }
        );

        const processed = new Set<HTMLElement>();
        let textNode: Node | null;
        while ((textNode = walker.nextNode())) {
          const parent = textNode.parentElement;
          if (
            parent instanceof HTMLElement &&
            parent.dataset.monitor3024 !== 'true' &&
            !processed.has(parent)
          ) {
            const isParentOfMarked = !!parent.querySelector('[data-monitor3024="true"]');
            if (hasDirectTargetText(parent) && !isParentOfMarked) {
              highlightElement(parent);
              processed.add(parent);
              markedCount++;
            }
          }
        }
      } catch (e) {
        console.warn('3024 监测助手: TreeWalker 扫描失败', e);
      }

      const interactiveTags = new Set([
        'BUTTON', 'A', 'INPUT', 'LABEL', 'SPAN', 'DIV', 'P', 'LI', 'TD', 'TH',
      ]);

      const allElements = document.querySelectorAll('*');
      for (const element of Array.from(allElements)) {
        if (!(element instanceof HTMLElement)) continue;
        if (element.dataset.monitor3024 === 'true') continue;
        if (!containsTargetText(element)) continue;

        const isParentOfMarked = !!element.querySelector('[data-monitor3024="true"]');
        if (isParentOfMarked) continue;

        const isInteractive = interactiveTags.has(element.tagName);
        const direct = hasDirectTargetText(element);
        if (isInteractive || direct || element.children.length === 0) {
          highlightElement(element);
          markedCount++;
        }
      }

      return markedCount;
    }

    function cleanupStaleMarkers(): boolean {
      const marked = Array.from(
        document.querySelectorAll<HTMLElement>('[data-monitor3024="true"]')
      );
      let changed = false;
      for (const el of marked) {
        if (!containsTargetText(el) || !document.body.contains(el)) {
          unhighlightElement(el);
          changed = true;
        }
      }
      return changed;
    }

    function scanForText(force = false): StatusResponse {
      if (isRestrictedPage() || !document.body) {
        return { found: currentStatus, nextScanAt, timestamp: Date.now() };
      }

      const now = Date.now();
      if (!force && now - lastScanTime < MIN_SCAN_INTERVAL_MS) {
        return { found: currentStatus, nextScanAt, timestamp: now };
      }

      if (isScanning) {
        return { found: currentStatus, nextScanAt, timestamp: now };
      }
      isScanning = true;

      try {
        lastScanTime = now;
        console.log('3024 监测助手: 开始扫描页面...', { targetText: TARGET_TEXT, force, url: location.href });

        cleanupStaleMarkers();
        const markedCount = markMatchingElements();
        const hasMarked = !!document.querySelector('[data-monitor3024="true"]');
        const found = hasMarked;

        if (found) {
          console.log(`3024 监测助手: ✅ 找到目标，共标记 ${markedCount} 个元素`);
          clearScanSchedule();
        } else {
          console.log('3024 监测助手: ❌ 未找到目标文字');
          // 未命中时先排程下一次扫描，再回写状态，确保 nextScanAt 已就绪并随消息一起广播
          scheduleNextScan();
        }

        // 稳定回写：无论命中与否，都把 (found, nextScanAt, url) 同步给 background/popup。
        // force=true 用于导航后/手动刷新，强制跨 URL 立即上报；其余由 reportStatus 内部幂等去重。
        reportStatus(found, force);

        return {
          found: currentStatus,
          nextScanAt,
          timestamp: Date.now(),
        };
      } finally {
        isScanning = false;
      }
    }

    function safeObserve(target: Node, options: MutationObserverInit): boolean {
      try {
        observer!.observe(target, options);
        return true;
      } catch (e) {
        console.error('3024 监测助手: MutationObserver 观察失败', {
          target: target.nodeName,
          error: e,
        });
        try {
          observer!.observe(target, { childList: true, subtree: true });
          return true;
        } catch (e2) {
          console.error('3024 监测助手: 降级观察也失败', e2);
          return false;
        }
      }
    }

    function shouldTriggerScan(mutation: MutationRecord): boolean {
      if (mutation.type === 'childList') {
        if (mutation.removedNodes.length > 0) {
          for (let i = 0; i < mutation.removedNodes.length; i++) {
            const node = mutation.removedNodes[i];
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = node as Element;
            if (
              el.hasAttribute?.('data-monitor3024') ||
              el.querySelector?.('[data-monitor3024="true"]')
            ) {
              return true;
            }
          }
        }
        if (mutation.addedNodes.length > 0) {
          for (let i = 0; i < mutation.addedNodes.length; i++) {
            const node = mutation.addedNodes[i];
            if (node.nodeType === Node.TEXT_NODE) return true;
            if (
              node.nodeType === Node.ELEMENT_NODE &&
              (node as Element).textContent &&
              (node as Element).textContent!.trim().length > 0
            ) {
              return true;
            }
          }
        }
      }
      if (mutation.type === 'characterData') {
        return true;
      }
      return false;
    }

    function debouncedScan() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      const now = Date.now();
      const wait = Math.max(
        0,
        MIN_DEBOUNCED_SCAN_INTERVAL_MS - (now - lastDebouncedScanTime)
      );
      debounceTimer = setTimeout(
        () => {
          lastDebouncedScanTime = Date.now();
          try {
            scanForText(false);
          } catch (e) {
            console.error('3024 监测助手: 防抖扫描出错', e);
          }
        },
        wait + DEBOUNCED_SCAN_DELAY_MS
      );
    }

    function initObserver() {
      if (observer) return;
      observer = new MutationObserver((mutations) => {
        try {
          let shouldScan = false;
          let relevant = 0;
          for (const mutation of mutations) {
            if (shouldTriggerScan(mutation)) {
              shouldScan = true;
              relevant++;
              if (relevant > 3) break;
            }
          }
          if (shouldScan) {
            debouncedScan();
          }
        } catch (e) {
          console.error('3024 监测助手: MutationObserver 回调出错', e);
          try {
            observer?.disconnect();
            if (document.documentElement) {
              safeObserve(document.documentElement, {
                childList: true,
                subtree: true,
                characterData: true,
              });
            }
          } catch (e2) {
            console.error('3024 监测助手: 重连 observer 失败', e2);
          }
        }
      });

      const root = document.documentElement || document.body;
      if (root) {
        const ok = safeObserve(root, {
          childList: true,
          subtree: true,
          characterData: true,
        });
        if (!ok) {
          console.warn('3024 监测助手: observer 初始化失败，启用轮询兜底');
          setInterval(() => {
            try {
              scanForText(false);
            } catch (e) {
              console.error('3024 监测助手: 轮询兜底失败', e);
            }
          }, 5000);
        }
      }
    }

    function stopObserver() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    }

    function start() {
      if (started) return;
      if (isRestrictedPage()) return;
      started = true;
      console.log('3024 监测助手: 启动扫描生命周期', location.href);

      const runInitial = () => {
        if (!started) return;
        scanForText(true);
        initObserver();
      };

      if (document.body) {
        runInitial();
      } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', runInitial, { once: true });
        const fallback = setTimeout(runInitial, 1500);
        window.addEventListener(
          'load',
          () => {
            clearTimeout(fallback);
            if (started && !document.body) runInitial();
          },
          { once: true }
        );
      } else {
        runInitial();
      }

      setTimeout(() => {
        if (started && document.body) scanForText(false);
      }, 800);
    }

    function stop(reason: string) {
      if (!started) return;
      started = false;
      console.log('3024 监测助手: 停止扫描生命周期', reason, location.href);
      clearScanSchedule();
      stopObserver();
    }

    function handlePageShow(event: PageTransitionEvent) {
      console.log('3024 监测助手: pageshow', { persisted: event.persisted, url: location.href });
      if (isRestrictedPage()) return;
      // bfcache 恢复：旧 DOM 和内存状态都还在，但定时器/MutationObserver 在 pagehide 时被停掉了，需要重启。
      // 对于非 bfcache 的 pageshow，content script 会被重新注入，这里由 boot() 负责启动。
      if (event.persisted) {
        started = false;
        // bfcache 恢复后 DOM 是旧快照，先清掉旧标记避免残留"已点击"假象
        clearAllMarkers();
        resetForNewDocument();
        // 立即回写新 URL + false 状态，避免 popup 短暂显示旧 URL 的"已锁定"
        nextScanAt = Date.now() + SCAN_INTERVAL_MS;
        reportStatus(false, true);
        start();
      }
    }

    function handlePageHide(event: PageTransitionEvent) {
      console.log('3024 监测助手: pagehide', { persisted: event.persisted });
      // bfcache 场景下停止定时器/observer，避免后台运行；恢复时由 pageshow 重启。
      // 非 bfcache 导航页面会被销毁，这里也安全清理。
      stop(event.persisted ? 'bfcache-pagehide' : 'unload');
    }

    // 监听 SPA 路由变化（history.pushState/replaceState、popstate、hashchange）
    let lastHref = location.href;
    function handleLocationMaybeChanged() {
      const current = location.href;
      if (current === lastHref) return;
      console.log('3024 监测助手: 检测到同文档导航', { from: lastHref, to: current });
      lastHref = current;

      if (isRestrictedPage()) {
        // 进入受限页面：先把新 URL + false 状态回写，再停止生命周期
        resetForNewDocument();
        reportStatus(false, true);
        stop('restricted-url');
        return;
      }

      // 同文档导航：旧页面的标记属于旧 URL，先清除再按新 URL 重新扫描
      clearAllMarkers();
      resetForNewDocument();

      // 先发送一条"过渡未命中"回写：让 background/popup 立刻拿到新 URL，
      // 避免 popup 在新页面扫描完成前继续显示旧 URL 的"已锁定"。
      // nextScanAt 先给一个占位值，随后 scanForText 会用真实排程覆盖它。
      nextScanAt = Date.now() + SCAN_INTERVAL_MS;
      reportStatus(false, true);

      if (!started) {
        start();
      } else {
        // 重新初始化 observer（目标节点可能已整体替换）
        stopObserver();
        initObserver();
        scanForText(true);
      }
    }

    function patchHistoryMethod(name: 'pushState' | 'replaceState') {
      const orig = history[name];
      if (typeof orig !== 'function') return;
      history[name] = function (this: History) {
        const result = orig.apply(this, arguments as any);
        // history API 调用后 URL 同步更新，异步触发检测
        setTimeout(handleLocationMaybeChanged, 0);
        return result;
      } as typeof orig;
    }

    browser.runtime.onMessage.addListener((message: any, _sender, sendResponse): true => {
      if (!message || typeof message !== 'object') return true;

      if (message.type === MESSAGE_TYPES.GET_STATUS) {
        // 先同步一次"当前 URL 与已标记元素是否仍匹配"，避免返回陈旧状态
        if (started && document.body) {
          cleanupStaleMarkers();
          const hasMarked = !!document.querySelector('[data-monitor3024="true"]');
          if (hasMarked !== currentStatus) {
            currentStatus = hasMarked;
          }
        }
        const response: StatusResponse = {
          found: currentStatus,
          nextScanAt,
          timestamp: Date.now(),
        };
        sendResponse(response);
        return true;
      }

      if (message.type === MESSAGE_TYPES.TRIGGER_SCAN) {
        try {
          if (!started && !isRestrictedPage()) {
            start();
          }
          const result = scanForText(true);
          sendResponse(result);
        } catch (e) {
          console.error('3024 监测助手: TRIGGER_SCAN 出错', e);
          sendResponse({
            found: currentStatus,
            nextScanAt,
            timestamp: Date.now(),
          });
        }
        return true;
      }

      return true;
    });

    function boot() {
      if (isRestrictedPage()) {
        console.log('3024 监测助手: 受限页面，跳过监测');
        return;
      }

      lastHref = location.href;

      // 拦截 history API 以感知 SPA 路由变化
      try {
        patchHistoryMethod('pushState');
        patchHistoryMethod('replaceState');
      } catch (e) {
        console.warn('3024 监测助手: 拦截 history API 失败', e);
      }
      window.addEventListener('popstate', handleLocationMaybeChanged);
      window.addEventListener('hashchange', handleLocationMaybeChanged);

      // bfcache 生命周期
      window.addEventListener('pageshow', handlePageShow);
      window.addEventListener('pagehide', handlePageHide);

      start();
    }

    boot();
  },
});
