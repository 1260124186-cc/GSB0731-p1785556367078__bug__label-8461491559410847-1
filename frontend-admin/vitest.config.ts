import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing';

// 使用 WXT 官方的 vitest 插件：自动注入 fake-browser（含 storage/tabs/runtime 的内存实现）
// 与 WXT 别名，使得依赖 wxt/storage、browser API 的核心逻辑可在测试中直接使用。
// 环境用 happy-dom：其 DOM/编码全局基于 Node 原生实现，避免 jsdom 覆盖
// TextEncoder/Uint8Array 触发 esbuild 不变量断言失败。
export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
  },
  plugins: [WxtVitest()],
});
