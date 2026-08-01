import { TARGET_TEXT, SCAN_INTERVAL_MS, UI_CONSTANTS, type StatusPayload } from './constants';

// 该模块把「动态 DOM 扫描/高亮清理」与「倒计时重扫生命周期」从内容脚本中抽离，
// 使其成为可在 jsdom 下单元测试的纯逻辑，同时保持与原内容脚本完全一致的行为。

// dataset 属性名（camelCase）与其对应的 HTML 属性选择器（kebab-case）。
// 二者不能混用：dataset.monitor3024Label 对应属性 data-monitor3024-label，
// 选择器必须用连字符形式，否则匹配不到（曾导致清理时标签残留）。
const MARK_ATTR = 'monitor3024';
const PREV_STYLE_ATTR = 'monitor3024Prev';
const LABEL_ATTR = 'monitor3024Label';
const MARK_SELECTOR = '[data-monitor3024="true"]';
const LABEL_SELECTOR = '[data-monitor3024-label="true"]';

// 给命中目标文本的元素加高亮，并记录原始内联样式以便还原。
export function highlightElement(element: Element): void {
  if (!(element instanceof HTMLElement)) return;
  if (element.dataset[MARK_ATTR] === 'true') return;

  element.dataset[PREV_STYLE_ATTR] = element.style.cssText;
  element.style.cssText += UI_CONSTANTS.HIGHLIGHT_STYLE;
  element.dataset[MARK_ATTR] = 'true';

  const label = element.ownerDocument.createElement('div');
  label.innerText = '已点击3024';
  label.style.cssText = UI_CONSTANTS.LABEL_STYLE;
  label.dataset[LABEL_ATTR] = 'true';

  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style && style.position === 'static') {
    element.style.position = 'relative';
  }
  element.appendChild(label);
}

// 目标消失时彻底清除高亮与注入标签，还原元素原始样式，保证页面与 popup 一致。
export function clearHighlights(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(MARK_SELECTOR).forEach((el) => {
    el.querySelectorAll(LABEL_SELECTOR).forEach((label) => label.remove());
    el.style.cssText = el.dataset[PREV_STYLE_ATTR] ?? '';
    delete el.dataset[MARK_ATTR];
    delete el.dataset[PREV_STYLE_ATTR];
  });
}

// 当前 DOM 中是否仍存在目标文本。
export function isTargetPresent(body: HTMLElement): boolean {
  return !!(body.textContent && body.textContent.includes(TARGET_TEXT));
}

// 扫描并标记页面中包含目标文本的元素，返回本次新标记数量。
export function markTargets(body: HTMLElement): number {
  let markedCount = 0;

  // 方法1: TreeWalker 查找直接包含目标文本的文本节点
  try {
    const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.textContent && node.textContent.includes(TARGET_TEXT)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT,
    });

    const processed = new Set<HTMLElement>();
    let textNode: Node | null;
    while ((textNode = walker.nextNode())) {
      const element = textNode.parentElement;
      if (
        element instanceof HTMLElement &&
        element.dataset[MARK_ATTR] !== 'true' &&
        !processed.has(element)
      ) {
        const hasDirectText = Array.from(element.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes(TARGET_TEXT)
        );
        const isParentOfMarked = element.querySelector(MARK_SELECTOR);
        if (hasDirectText && !isParentOfMarked) {
          highlightElement(element);
          processed.add(element);
          markedCount++;
        }
      }
    }
  } catch {
    // TreeWalker 在极端 DOM 下可能抛错，忽略并走方法2
  }

  // 方法2: 遍历所有元素兜底，避免遗漏
  const interactive = ['BUTTON', 'A', 'INPUT', 'LABEL', 'SPAN', 'DIV', 'P', 'LI', 'TD', 'TH'];
  body.querySelectorAll('*').forEach((element) => {
    if (!(element instanceof HTMLElement) || element.dataset[MARK_ATTR] === 'true') return;
    const text = (element.textContent || '').trim();
    if (!text.includes(TARGET_TEXT)) return;

    const hasDirectText = Array.from(element.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes(TARGET_TEXT)
    );
    const isParentOfMarked = element.querySelector(MARK_SELECTOR);
    const isInteractive = interactive.includes(element.tagName);
    if ((isInteractive || hasDirectText || element.children.length === 0) && !isParentOfMarked) {
      highlightElement(element);
      markedCount++;
    }
  });

  return markedCount;
}

// 扫描一次并根据结果维护高亮，返回目标是否存在（供上层同步状态）。
export function scanOnce(body: HTMLElement): boolean {
  const marked = markTargets(body);
  const present = marked > 0 || isTargetPresent(body);
  if (!present) {
    // 目标消失：彻底清理，保证下次能重新标记且展示一致。
    clearHighlights(body);
  }
  return present;
}

export interface RescanOptions {
  intervalMs?: number;
  now?: () => number;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

/**
 * 倒计时重扫控制器：内容脚本持有的唯一重扫来源。
 * - 未命中时排队一次重扫；每轮触发后先清空记账，若仍未命中则由 reconcile 重新排队，形成持续循环。
 * - 命中时清除定时器。
 * - popup 通过 getPayload() 读取剩余秒数展示，二者语义一致。
 */
export class RescanController {
  private currentStatus = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextScanAt: number | null = null;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly setTimer: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;

  constructor(
    // 执行一次扫描并返回目标是否存在。控制器据此维护倒计时。
    private readonly scan: () => boolean,
    // 状态变化回调（用于上报/持久化/广播）。
    private readonly onStatus: (found: boolean, payload: StatusPayload) => void,
    options: RescanOptions = {}
  ) {
    this.intervalMs = options.intervalMs ?? SCAN_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h));
  }

  get found(): boolean {
    return this.currentStatus;
  }

  nextScanInSeconds(): number | null {
    if (this.nextScanAt === null) return null;
    return Math.max(0, Math.ceil((this.nextScanAt - this.now()) / 1000));
  }

  getPayload(): StatusPayload {
    return { found: this.currentStatus, nextScanInSeconds: this.nextScanInSeconds() };
  }

  clearRescan(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.nextScanAt = null;
  }

  private scheduleNextScan(): void {
    this.clearRescan();
    this.nextScanAt = this.now() + this.intervalMs;
    this.timer = this.setTimer(() => {
      // 先清空本轮记账，使本次扫描仍未命中时 reconcile 会重新排队，形成持续循环。
      this.timer = null;
      this.nextScanAt = null;
      const present = this.scan();
      this.reconcile(present);
    }, this.intervalMs);
  }

  // 根据扫描结果同步状态并维护倒计时生命周期。
  reconcile(found: boolean): void {
    this.currentStatus = found;
    if (found) {
      this.clearRescan();
    } else if (this.nextScanAt === null) {
      this.scheduleNextScan();
    }
    this.onStatus(found, this.getPayload());
  }
}
