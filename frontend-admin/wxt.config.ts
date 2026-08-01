import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifest: {
    name: "3024 监测助手",
    description: "监测页面内容中的'查看3024结果'文字",
    version: "1.0.0",
    permissions: ["storage", "activeTab", "tabs", "scripting"],
  },
  modules: ['@wxt-dev/module-vue'],
  vite: () => ({
    ssr: {
      noExternal: ['element-plus'],
    },
  }),
});
