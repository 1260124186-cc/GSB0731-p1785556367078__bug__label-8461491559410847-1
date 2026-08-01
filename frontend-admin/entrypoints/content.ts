import { defineContentScript } from 'wxt/sandbox';
import { MESSAGE_TYPES, type StatusPayload } from '../utils/constants';
import { RescanController, scanOnce } from '../utils/monitor-core';

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    console.log('3024 监测助手: 内容脚本已加载');

    // 上报状态给 background（由其做持久化与广播），携带剩余倒计时以便 popup 精确同步。
    async function reportStatus(_found: boolean, payload: StatusPayload) {
      try {
        await browser.runtime.sendMessage({
          type: MESSAGE_TYPES.STATUS_UPDATE,
          found: payload.found,
          nextScanInSeconds: payload.nextScanInSeconds,
        });
      } catch (e) {
        // background 可能尚未就绪或已休眠，忽略。
      }
    }

    // 倒计时生命周期单一来源：控制器持有唯一的重扫定时器，
    // 未命中时持续循环重扫，popup 只读取剩余秒数展示，二者永远一致。
    const controller = new RescanController(
      () => (document.body ? scanOnce(document.body) : false),
      reportStatus
    );

    function runScan(): boolean {
      if (!document.body) {
        console.log('3024 监测助手: body不存在，跳过扫描');
        return controller.found;
      }
      const present = scanOnce(document.body);
      controller.reconcile(present);
      return present;
    }

    // 监听来自 popup 的消息（固定协议）。
    browser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (message?.type === MESSAGE_TYPES.GET_STATUS) {
        // 仅查询：以实际 DOM 标记为准校正状态，不强制重扫。
        const hasMarked = !!document.querySelector('[data-monitor3024="true"]');
        if (hasMarked !== controller.found) {
          controller.reconcile(hasMarked);
        }
        sendResponse(controller.getPayload());
        return true;
      }

      if (message?.type === MESSAGE_TYPES.TRIGGER_SCAN) {
        console.log('3024 监测助手: 收到扫描请求，立即扫描');
        runScan(); // 强制扫描
        // 稍作延迟确保标记已落地后再回包。
        setTimeout(() => sendResponse(controller.getPayload()), 50);
        return true; // 保持消息通道开放以支持异步 sendResponse
      }

      return true;
    });

    // 扫描节流：避免短时间内重复扫描（初始加载与 MutationObserver 共用）。
    let lastScanTime = 0;
    const MIN_SCAN_INTERVAL_MS = 600;

    function scanForText(force = false) {
      if (!document.body) return;
      const now = Date.now();
      if (!force && now - lastScanTime < MIN_SCAN_INTERVAL_MS) {
        return; // 节流：距上次扫描过近则跳过
      }
      lastScanTime = now;
      runScan();
    }

    // 统一调度：仅在需要时触发一次扫描。
    function scheduleScan() {
      if (document.body) {
        scanForText();
      }
    }

    // body 就绪时立即扫描一次
    if (document.body) {
      scheduleScan();
    } else {
      const bodyObserver = new MutationObserver(() => {
        if (document.body) {
          scheduleScan();
          bodyObserver.disconnect();
        }
      });
      bodyObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scheduleScan);
    } else {
      scheduleScan();
    }

    if (document.readyState !== 'complete') {
      window.addEventListener('load', scheduleScan);
    } else {
      scheduleScan();
    }

    // 单一延迟扫描，覆盖动态加载内容
    setTimeout(scheduleScan, 800);

    // 防抖：避免 MutationObserver 触发过于频繁
    let scanTimeout: ReturnType<typeof setTimeout> | null = null;
    let lastDebouncedScanTime = 0;
    const MIN_DEBOUNCED_SCAN_INTERVAL_MS = 2000;

    function debouncedScan() {
      const now = Date.now();
      if (now - lastDebouncedScanTime < MIN_DEBOUNCED_SCAN_INTERVAL_MS) {
        return;
      }
      if (scanTimeout) {
        clearTimeout(scanTimeout);
      }
      scanTimeout = setTimeout(() => {
        try {
          lastDebouncedScanTime = Date.now();
          scanForText();
        } catch (e) {
          console.error('3024 监测助手: 防抖扫描出错', e);
        }
      }, 500);
    }

    function safeObserve(target: Node, options: MutationObserverInit) {
      try {
        observer.observe(target, options);
        return true;
      } catch (e) {
        console.error('3024 监测助手: MutationObserver 观察失败', { target: target.nodeName, error: e, options });
        try {
          observer.observe(target, { childList: true, subtree: true });
          console.log('3024 监测助手: 使用安全选项重新观察成功');
          return true;
        } catch (e2) {
          console.error('3024 监测助手: 使用安全选项观察也失败', e2);
          return false;
        }
      }
    }

    // 动态 DOM 监听策略：新增节点、移除节点、文本变化都可能改变目标存在性，
    // 三类变化均触发重扫，确保目标出现或消失都能被感知。
    function shouldTriggerScan(mutation: MutationRecord): boolean {
      if (mutation.addedNodes.length > 0) {
        for (let i = 0; i < mutation.addedNodes.length; i++) {
          const node = mutation.addedNodes[i];
          if (node.nodeType === Node.TEXT_NODE ||
              (node.nodeType === Node.ELEMENT_NODE && (node as Element).textContent)) {
            return true;
          }
        }
      }

      // 移除节点可能意味着目标消失，需要重扫以恢复“未找到”状态与倒计时。
      if (mutation.removedNodes.length > 0) {
        for (let i = 0; i < mutation.removedNodes.length; i++) {
          const node = mutation.removedNodes[i];
          if (node.nodeType === Node.TEXT_NODE ||
              (node.nodeType === Node.ELEMENT_NODE && (node as Element).textContent)) {
            return true;
          }
        }
      }

      if (mutation.type === 'characterData') {
        return true;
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
            console.warn('3024 监测助手: 处理 mutation 时出错', e);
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
            safeObserve(document.body, { childList: true, subtree: true, characterData: true });
          }
        } catch (e2) {
          console.error('3024 监测助手: 重新初始化 observer 失败', e2);
        }
      }
    });

    // 开始观察DOM变化
    if (document.body) {
      const observeSuccess = safeObserve(document.body, { childList: true, subtree: true, characterData: true });
      if (!observeSuccess) {
        console.warn('3024 监测助手: 无法观察 document.body，将使用轮询方式');
        setInterval(() => {
          try {
            scanForText();
          } catch (e) {
            console.error('3024 监测助手: 轮询扫描出错', e);
          }
        }, 5000);
      }
    } else {
      const bodyObserver = new MutationObserver(() => {
        try {
          if (document.body) {
            const observeSuccess = safeObserve(document.body, { childList: true, subtree: true, characterData: true });
            if (observeSuccess) {
              bodyObserver.disconnect();
            }
          }
        } catch (e) {
          console.error('3024 监测助手: bodyObserver 回调出错', e);
        }
      });

      try {
        bodyObserver.observe(document.documentElement, { childList: true });
      } catch (e) {
        console.error('3024 监测助手: 无法观察 documentElement', e);
      }
    }

    // 页面卸载时清理定时器，避免泄漏。
    window.addEventListener('pagehide', () => controller.clearRescan());
  },
});
