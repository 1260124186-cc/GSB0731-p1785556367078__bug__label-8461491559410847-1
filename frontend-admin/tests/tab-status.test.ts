import { describe, it, expect, beforeEach } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { readTabStatus, writeTabStatus, clearTabStatus } from '../utils/tab-status';
import { tabStatusKey } from '../utils/constants';

describe('按标签页存储与切标签恢复', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('不同标签页各自独立存储，互不覆盖', async () => {
    await writeTabStatus(1, true);
    await writeTabStatus(2, false);

    // 切回标签页 1：应恢复它自己的结果（回归 bug：原全局单键会被标签页2覆盖）
    expect(await readTabStatus(1)).toBe(true);
    expect(await readTabStatus(2)).toBe(false);
  });

  it('写入后覆盖同一标签页仅影响该标签页', async () => {
    await writeTabStatus(1, true);
    await writeTabStatus(2, true);
    await writeTabStatus(1, false); // 标签页1重扫变未命中

    expect(await readTabStatus(1)).toBe(false);
    expect(await readTabStatus(2)).toBe(true); // 标签页2不受影响
  });

  it('未写入过的标签页读取返回 null', async () => {
    expect(await readTabStatus(999)).toBeNull();
  });

  it('键使用 tabId 前缀，确保多标签页键互不相同', () => {
    expect(tabStatusKey(1)).not.toBe(tabStatusKey(2));
    expect(tabStatusKey(42)).toBe('local:found_3024:42');
  });

  it('标签页关闭后清理其状态，不影响其它标签页', async () => {
    await writeTabStatus(1, true);
    await writeTabStatus(2, true);

    await clearTabStatus(1);

    expect(await readTabStatus(1)).toBeNull();
    expect(await readTabStatus(2)).toBe(true);
  });
});
