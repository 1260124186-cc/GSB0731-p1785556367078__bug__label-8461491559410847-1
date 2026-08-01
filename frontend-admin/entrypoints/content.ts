import { defineContentScript } from 'wxt/sandbox';
import { storage } from 'wxt/storage';
import { TARGET_TEXT, STORAGE_KEYS, UI_CONSTANTS } from '../utils/constants';

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    console.log('3024 监测助手: 内容脚本已加载');

    let checkInterval: NodeJS.Timeout | null = null;
    let currentStatus = false; // 保存当前状态

    // 监听来自 popup 的消息
    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === 'GET_STATUS') {
        console.log('3024 监测助手: 收到状态查询，当前状态:', currentStatus);
        // 检查是否有已标记的元素，确保状态准确
        const hasMarked = document.querySelector('[data-monitor3024="true"]');
        const actualStatus = !!hasMarked;
        if (actualStatus !== currentStatus) {
          currentStatus = actualStatus;
          updateStatus(actualStatus);
        }
        sendResponse({ found: currentStatus });
      } else if (message.type === 'TRIGGER_SCAN') {
        console.log('3024 监测助手: 收到扫描请求，立即扫描');
        // 执行扫描并等待完成
        scanForText();
        // 延迟一点返回，确保状态已更新
        setTimeout(() => {
          // 再次检查是否有已标记的元素
          const hasMarked = document.querySelector('[data-monitor3024="true"]');
          const actualStatus = !!hasMarked;
          if (actualStatus !== currentStatus) {
            currentStatus = actualStatus;
            updateStatus(actualStatus);
          }
          sendResponse({ found: currentStatus });
        }, 100);
        return true; // 保持消息通道开放
      }
      return true;
    });

    async function updateStatus(found: boolean) {
      currentStatus = found; // 更新本地状态
      try {
        await storage.setItem(STORAGE_KEYS.FOUND_3024, found);
        console.log('3024 监测助手: 状态已更新到存储', found);
        // 通过 background 广播状态变化
        try {
          await browser.runtime.sendMessage({ type: 'STATUS_UPDATE', found });
        } catch (e) {
          // background 可能还没准备好，忽略
        }
      } catch (e) {
        console.error('3024 监测助手: 更新状态失败', e);
      }
    }

    function highlightElement(element: Element) {
      if (element instanceof HTMLElement) {
        if (element.dataset.monitor3024 === 'true') return;

        element.style.cssText += UI_CONSTANTS.HIGHLIGHT_STYLE;
        element.dataset.monitor3024 = 'true';

        const label = document.createElement('div');
        label.innerText = '已点击3024';
        label.style.cssText = UI_CONSTANTS.LABEL_STYLE;

        const style = window.getComputedStyle(element);
        if (style.position === 'static') {
            element.style.position = 'relative';
        }
        element.appendChild(label);
      }
    }

    // 扫描节流：避免短时间内重复扫描（初始加载与 MutationObserver 共用）
    let lastScanTime = 0;
    const MIN_SCAN_INTERVAL_MS = 600; // 最小扫描间隔，减少重复扫描

    function scanForText() {
      if (!document.body) {
        console.log('3024 监测助手: body不存在，跳过扫描');
        return;
      }

      const now = Date.now();
      if (now - lastScanTime < MIN_SCAN_INTERVAL_MS) {
        return; // 节流：距上次扫描过近则跳过
      }
      lastScanTime = now;

      console.log('3024 监测助手: 开始扫描页面...', { targetText: TARGET_TEXT });

      let found = false;
      let markedCount = 0;

      // 方法1: 使用 TreeWalker 查找所有包含目标文本的文本节点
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
            }
          }
        );

        const processedElements = new Set<HTMLElement>();

        let textNode;
        while ((textNode = walker.nextNode())) {
          if (textNode.parentElement) {
            const element = textNode.parentElement;
            if (element instanceof HTMLElement && 
                element.dataset.monitor3024 !== 'true' && 
                !processedElements.has(element)) {
              
              // 检查是否是直接包含文本的节点（避免匹配到父容器）
              const hasDirectText = Array.from(element.childNodes).some(node => 
                node.nodeType === Node.TEXT_NODE && 
                node.textContent && 
                node.textContent.includes(TARGET_TEXT)
              );

              // 检查是否是已经被标记元素的父容器
              const isParentOfMarked = element.querySelector('[data-monitor3024="true"]');
              
              if (hasDirectText && !isParentOfMarked) {
                highlightElement(element);
                processedElements.add(element);
                found = true;
                markedCount++;
                console.log('3024 监测助手: ✅ 标记元素', element.tagName, element.textContent?.substring(0, 50));
              }
            }
          }
        }
      } catch (e) {
        console.log('3024 监测助手: TreeWalker出错', e);
      }

      // 方法2: 遍历所有元素，确保不遗漏任何包含目标文本的元素
      const allElements = document.querySelectorAll('*');
      for (const element of allElements) {
        if (element instanceof HTMLElement && element.dataset.monitor3024 !== 'true') {
          const text = (element.textContent || element.innerText || '').trim();
          if (text && text.includes(TARGET_TEXT)) {
            // 检查是否是直接包含文本的节点
            const hasDirectText = Array.from(element.childNodes).some(node => 
              node.nodeType === Node.TEXT_NODE && 
              node.textContent && 
              node.textContent.includes(TARGET_TEXT)
            );

            // 检查是否是已经被标记元素的父容器
            const isParentOfMarked = element.querySelector('[data-monitor3024="true"]');
            
            // 对于按钮、链接等交互元素，或者直接包含文本的节点，进行标记
            const isInteractiveElement = ['BUTTON', 'A', 'INPUT', 'LABEL', 'SPAN', 'DIV', 'P', 'LI', 'TD', 'TH'].includes(element.tagName);
            
            if ((isInteractiveElement || hasDirectText || element.children.length === 0) && !isParentOfMarked) {
              highlightElement(element);
              found = true;
              markedCount++;
              console.log('3024 监测助手: ✅ 标记元素', element.tagName, element.textContent?.substring(0, 50));
            }
          }
        }
      }

      // 检查是否有已标记的元素（可能之前已经标记过）
      const hasMarked = document.querySelector('[data-monitor3024="true"]');
      const actualFound = found || !!hasMarked;
      
      if (actualFound) {
        console.log(`3024 监测助手: ✅ 共找到并标记了 ${markedCount} 个元素`);
        currentStatus = true;
        updateStatus(true);
        if (checkInterval) {
          clearInterval(checkInterval);
          checkInterval = null;
        }
      } else {
        console.log('3024 监测助手: ❌ 未找到目标文字');
        currentStatus = false;
        updateStatus(false);
        if (!checkInterval) {
          checkInterval = setInterval(() => {
            console.log('3024 监测助手: 重新扫描中...');
            scanForText();
          }, 30000);
        }
      }
    }

    // 统一调度：仅在需要时触发一次扫描，避免重复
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

    // 仅在一处监听 DOMContentLoaded，避免与 load 重复扫描（节流会合并）
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scheduleScan);
    } else {
      scheduleScan();
    }

    // 仅在一处监听 load
    if (document.readyState !== 'complete') {
      window.addEventListener('load', scheduleScan);
    } else {
      scheduleScan();
    }

    // 单一延迟扫描，覆盖动态加载内容（替代原 200ms/500ms/1000ms 多次扫描）
    setTimeout(scheduleScan, 800);

    // 防抖函数，避免 MutationObserver 触发过于频繁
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

    // MutationObserver 错误处理包装函数
    function safeObserve(target: Node, options: MutationObserverInit) {
      try {
        observer.observe(target, options);
        return true;
      } catch (e) {
        console.error('3024 监测助手: MutationObserver 观察失败', {
          target: target.nodeName,
          error: e,
          options
        });
        // 尝试使用更宽松的选项重新观察
        try {
          const safeOptions: MutationObserverInit = {
            childList: true,
            subtree: true
          };
          observer.observe(target, safeOptions);
          console.log('3024 监测助手: 使用安全选项重新观察成功');
          return true;
        } catch (e2) {
          console.error('3024 监测助手: 使用安全选项观察也失败', e2);
          return false;
        }
      }
    }

    // 智能判断是否需要扫描：过滤掉样式变化、属性变化等不相关的变化
    function shouldTriggerScan(mutation: MutationRecord): boolean {
      // 只关注节点添加和文本内容变化
      if (mutation.addedNodes.length > 0) {
        // 检查添加的节点是否包含文本内容
        for (let i = 0; i < mutation.addedNodes.length; i++) {
          const node = mutation.addedNodes[i];
          if (node.nodeType === Node.TEXT_NODE || 
              (node.nodeType === Node.ELEMENT_NODE && (node as Element).textContent)) {
            return true;
          }
        }
      }
      
      if (mutation.type === 'characterData') {
        // 文本节点内容变化
        return true;
      }

      // 忽略属性变化、样式变化等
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
              // 如果发现多个相关变化，直接触发扫描
              if (relevantMutations > 3) {
                break;
              }
            }
          } catch (e) {
            console.warn('3024 监测助手: 处理 mutation 时出错', e);
            // 继续处理其他 mutations
          }
        }

        // 只有在有相关变化时才触发扫描
        if (shouldScan) {
          debouncedScan();
        }
      } catch (e) {
        console.error('3024 监测助手: MutationObserver 回调出错', e);
        // 尝试重新初始化 observer
        try {
          observer.disconnect();
          if (document.body) {
            safeObserve(document.body, {
              childList: true,
              subtree: true,
              characterData: true
            });
          }
        } catch (e2) {
          console.error('3024 监测助手: 重新初始化 observer 失败', e2);
        }
      }
    });

    // 开始观察DOM变化
    if (document.body) {
      const observeSuccess = safeObserve(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
      if (!observeSuccess) {
        console.warn('3024 监测助手: 无法观察 document.body，将使用轮询方式');
        // 如果观察失败，使用轮询作为备选方案
        setInterval(() => {
          try {
            scanForText();
          } catch (e) {
            console.error('3024 监测助手: 轮询扫描出错', e);
          }
        }, 5000);
      }
    } else {
      // 如果body还不存在，等待它出现
      const bodyObserver = new MutationObserver(() => {
        try {
          if (document.body) {
            const observeSuccess = safeObserve(document.body, {
              childList: true,
              subtree: true,
              characterData: true
            });
            if (observeSuccess) {
              bodyObserver.disconnect();
            }
          }
        } catch (e) {
          console.error('3024 监测助手: bodyObserver 回调出错', e);
        }
      });
      
      try {
        bodyObserver.observe(document.documentElement, {
          childList: true
        });
      } catch (e) {
        console.error('3024 监测助手: 无法观察 documentElement', e);
      }
    }
  },
});
