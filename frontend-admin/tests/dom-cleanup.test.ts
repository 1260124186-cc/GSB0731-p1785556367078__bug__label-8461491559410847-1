import { describe, it, expect, beforeEach } from 'vitest';
import { scanOnce, markTargets, clearHighlights } from '../utils/monitor-core';
import { TARGET_TEXT } from '../utils/constants';

describe('动态 DOM 扫描与消失清理', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('命中目标时高亮元素并注入"已点击3024"标签', () => {
    document.body.innerHTML = `<button id="t">${TARGET_TEXT}</button>`;
    const present = scanOnce(document.body);

    expect(present).toBe(true);
    const marked = document.querySelector('[data-monitor3024="true"]') as HTMLElement;
    expect(marked).not.toBeNull();
    expect(marked.id).toBe('t');
    // 注入了红框高亮
    expect(marked.style.cssText).toContain('border');
    // 注入了标签
    const label = marked.querySelector('[data-monitor3024-label="true"]');
    expect(label?.textContent).toBe('已点击3024');
  });

  it('目标从 DOM 消失后，再次扫描会清掉高亮、标签并还原原始样式', () => {
    const btn = document.createElement('button');
    btn.id = 't';
    btn.style.color = 'blue'; // 原始内联样式
    btn.textContent = TARGET_TEXT;
    document.body.appendChild(btn);

    expect(scanOnce(document.body)).toBe(true);
    expect(document.querySelectorAll('[data-monitor3024="true"]').length).toBe(1);

    // 模拟动态页面：目标文本被移除（保留元素，仅改文本）
    btn.textContent = '别的内容';
    const present = scanOnce(document.body);

    expect(present).toBe(false);
    // 高亮标记、注入标签全部清除
    expect(document.querySelectorAll('[data-monitor3024="true"]').length).toBe(0);
    expect(document.querySelectorAll('[data-monitor3024-label="true"]').length).toBe(0);
    // 原始内联样式被还原，未残留红框/relative
    expect(btn.style.cssText).toBe('color: blue;');
    expect(btn.dataset.monitor3024Prev).toBeUndefined();
  });

  it('目标元素被整体移除后，扫描判定为未命中且页面无残留标记', () => {
    document.body.innerHTML = `<div><span>${TARGET_TEXT}</span></div>`;
    expect(scanOnce(document.body)).toBe(true);

    // 整节点移除
    document.body.innerHTML = '<div>无关内容</div>';
    const present = scanOnce(document.body);

    expect(present).toBe(false);
    expect(document.querySelector('[data-monitor3024="true"]')).toBeNull();
    expect(document.querySelector('[data-monitor3024-label="true"]')).toBeNull();
  });

  it('目标消失后重新出现，可再次被标记（清理后状态可复用）', () => {
    document.body.innerHTML = `<button>${TARGET_TEXT}</button>`;
    expect(scanOnce(document.body)).toBe(true);

    document.body.innerHTML = '<button>无关</button>';
    expect(scanOnce(document.body)).toBe(false);

    document.body.innerHTML = `<button>${TARGET_TEXT}</button>`;
    expect(scanOnce(document.body)).toBe(true);
    expect(document.querySelectorAll('[data-monitor3024="true"]').length).toBe(1);
  });

  it('重复扫描不会重复标记同一元素或叠加标签', () => {
    document.body.innerHTML = `<button>${TARGET_TEXT}</button>`;
    const first = markTargets(document.body);
    const second = markTargets(document.body);

    expect(first).toBe(1);
    expect(second).toBe(0); // 已标记的元素不再重复标记
    expect(document.querySelectorAll('[data-monitor3024-label="true"]').length).toBe(1);
  });

  it('clearHighlights 可独立清理任意根节点下的高亮', () => {
    document.body.innerHTML = `<p>${TARGET_TEXT}</p>`;
    markTargets(document.body);
    expect(document.querySelector('[data-monitor3024="true"]')).not.toBeNull();

    clearHighlights(document.body);
    expect(document.querySelector('[data-monitor3024="true"]')).toBeNull();
    expect(document.querySelector('[data-monitor3024-label="true"]')).toBeNull();
  });
});
