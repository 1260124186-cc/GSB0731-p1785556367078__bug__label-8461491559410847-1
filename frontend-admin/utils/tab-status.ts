import { storage } from 'wxt/storage';
import { tabStatusKey } from './constants';

// 按标签页存储方案的读写封装：所有持久化都经由该模块，
// 保证每个 tabId 使用独立键，切换标签页时互不覆盖、可各自恢复。
export async function readTabStatus(tabId: number): Promise<boolean | null> {
  const value = await storage.getItem<boolean>(tabStatusKey(tabId));
  return typeof value === 'boolean' ? value : null;
}

export async function writeTabStatus(tabId: number, found: boolean): Promise<void> {
  await storage.setItem(tabStatusKey(tabId), found);
}

export async function clearTabStatus(tabId: number): Promise<void> {
  await storage.removeItem(tabStatusKey(tabId));
}
