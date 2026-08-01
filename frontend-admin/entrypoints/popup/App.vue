<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { ElMessage } from 'element-plus';
import { storage } from 'wxt/storage';
import {
  MESSAGE_TYPES,
  STORAGE_KEYS,
  type TabState,
  type StatusResponse,
} from '../../utils/constants';

const status = ref<boolean>(false);
const loading = ref<boolean>(false);
const nextScanAt = ref<number | null>(null);
const now = ref<number>(Date.now());
const activeTabId = ref<number | null>(null);
const activeUrl = ref<string | null>(null);
const isRestricted = ref<boolean>(false);

const countdown = computed<number>(() => {
  if (status.value || loading.value || !nextScanAt.value) return 0;
  return Math.max(0, Math.ceil((nextScanAt.value - now.value) / 1000));
});

let tickTimer: ReturnType<typeof setInterval> | null = null;
let messageListener: ((message: any) => void) | null = null;
let tabActivatedListener: ((info: { tabId: number }) => void) | null = null;
let tabUpdatedListener:
  | ((tabId: number, changeInfo: { status?: string; url?: string }) => void)
  | null = null;
let tabRemovedListener: ((tabId: number) => void) | null = null;
let unwatchStorage: (() => void) | null = null;

function applyState(state: Partial<TabState> | null | undefined) {
  if (!state) return;
  // 若缓存中记录的 URL 与当前活动 tab 的 URL 不一致，说明是旧页面的残留状态，不能直接展示
  if (
    activeUrl.value &&
    state.url &&
    state.url !== activeUrl.value
  ) {
    return;
  }
  status.value = !!state.found;
  nextScanAt.value = state.found ? null : state.nextScanAt ?? null;
}

function isRestrictedUrl(url?: string | null): boolean {
  if (!url) return false;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('devtools://') ||
    url.startsWith('view-source:')
  );
}

async function getActiveTab(): Promise<any | null> {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch {
    return null;
  }
}

async function readCachedState(tabId: number): Promise<TabState | null> {
  try {
    const raw = await storage.getItem<Record<string, TabState>>(STORAGE_KEYS.TAB_STATES);
    if (raw && typeof raw === 'object') {
      return raw[String(tabId)] || null;
    }
  } catch (e) {
    console.warn('3024 监测助手: 读取缓存状态失败', e);
  }
  return null;
}

async function sendToContent<T = any>(
  tabId: number,
  message: unknown
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = (await browser.tabs.sendMessage(tabId, message)) as T | undefined;
      if (resp) return resp;
    } catch {
      if (attempt === 0) {
        try {
          await browser.scripting?.executeScript?.({
            target: { tabId },
            files: ['content-scripts/content.js'],
          });
          await new Promise((r) => setTimeout(r, 300));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function requestScan(tabId: number): Promise<StatusResponse | null> {
  const resp = await sendToContent<StatusResponse>(tabId, {
    type: MESSAGE_TYPES.TRIGGER_SCAN,
  });
  if (resp && typeof resp.found === 'boolean') return resp;
  return null;
}

async function requestStatus(tabId: number): Promise<StatusResponse | null> {
  const resp = await sendToContent<StatusResponse>(tabId, {
    type: MESSAGE_TYPES.GET_STATUS,
  });
  if (resp && typeof resp.found === 'boolean') return resp;
  return null;
}

async function syncWithTab(
  tabId: number,
  options: { force?: boolean; silent?: boolean; resetView?: boolean } = {}
) {
  const { force = false, silent = false, resetView = false } = options;
  loading.value = true;
  if (resetView) {
    // 跨文档导航：新页面的扫描结果尚未回来，先清掉旧页面的展示
    status.value = false;
    nextScanAt.value = null;
  }
  try {
    if (!force) {
      const cached = await readCachedState(tabId);
      if (cached) applyState(cached);
    }
    // 先尝试轻量查询；失败或强制时回落到 TRIGGER_SCAN
    let resp: StatusResponse | null = null;
    if (!force) {
      resp = await requestStatus(tabId);
    }
    if (!resp) {
      resp = await requestScan(tabId);
    }
    if (resp) {
      applyState({
        found: resp.found,
        nextScanAt: resp.nextScanAt,
        timestamp: resp.timestamp,
      });
    } else if (!silent) {
      ElMessage.warning('无法连接到页面');
    }
  } catch (e) {
    console.error('3024 监测助手: 同步标签状态失败', e);
    if (!silent) ElMessage.error('扫描失败');
  } finally {
    loading.value = false;
  }
}

async function focusTab(tab: { id: number; url?: string | null }) {
  activeTabId.value = tab.id;
  activeUrl.value = tab.url || null;
  const restricted = isRestrictedUrl(tab.url);
  isRestricted.value = restricted;
  if (restricted) {
    status.value = false;
    nextScanAt.value = null;
    return;
  }
  await syncWithTab(tab.id, { force: false, silent: true });
}

async function handleActiveTabChanged() {
  const tab = await getActiveTab();
  if (!tab || typeof tab.id !== 'number') {
    activeTabId.value = null;
    activeUrl.value = null;
    isRestricted.value = true;
    status.value = false;
    nextScanAt.value = null;
    return;
  }
  await focusTab(tab);
}

async function manualRefresh() {
  if (loading.value || isRestricted.value) return;
  const tab = await getActiveTab();
  if (!tab?.id) return;
  activeTabId.value = tab.id;
  loading.value = true;
  const start = Date.now();
  const resp = await requestScan(tab.id);
  const elapsed = Date.now() - start;
  if (elapsed < 600) {
    await new Promise((r) => setTimeout(r, 600 - elapsed));
  }
  if (resp) {
    applyState({
      found: resp.found,
      nextScanAt: resp.nextScanAt,
      timestamp: resp.timestamp,
    });
    ElMessage.success('扫描完成');
  } else {
    ElMessage.warning('无法连接到页面');
  }
  loading.value = false;
}

onMounted(async () => {
  tickTimer = setInterval(() => {
    now.value = Date.now();
  }, 1000);

  messageListener = (message: any) => {
    if (!message || message.type !== MESSAGE_TYPES.STATUS_CHANGED) return;
    if (activeTabId.value != null && message.tabId !== activeTabId.value) return;
    // 若广播附带了 url 且与当前活动 URL 不一致，说明是旧页面的状态，忽略
    if (
      activeUrl.value &&
      message.url &&
      message.url !== activeUrl.value
    ) {
      return;
    }
    // SPA 路由变化（无 tabs.onUpdated url 事件）：content 上报的 url 作为新基准
    if (message.url && message.url !== activeUrl.value) {
      activeUrl.value = message.url;
      isRestricted.value = isRestrictedUrl(message.url);
    }
    applyState({
      found: !!message.found,
      nextScanAt: message.nextScanAt ?? null,
      timestamp: message.timestamp,
      url: message.url,
    });
  };
  browser.runtime.onMessage.addListener(messageListener);

  tabActivatedListener = () => {
    handleActiveTabChanged();
  };
  browser.tabs.onActivated.addListener(tabActivatedListener);

  tabUpdatedListener = (tabId, changeInfo) => {
    if (activeTabId.value !== tabId) return;

    // URL 变化（同 tab 新文档/新 SPA 路由）：立即让旧视图失效，并等 status=complete 后强制扫描
    if (changeInfo.url && changeInfo.url !== activeUrl.value) {
      activeUrl.value = changeInfo.url;
      const restricted = isRestrictedUrl(changeInfo.url);
      isRestricted.value = restricted;
      status.value = false;
      nextScanAt.value = null;
      if (restricted) return;
    }

    if (changeInfo.status === 'complete') {
      // 页面加载完成：强制重新扫描新页面内容，不信任旧缓存
      if (isRestricted.value) return;
      syncWithTab(tabId, { force: true, silent: true, resetView: false });
    }
  };
  browser.tabs.onUpdated.addListener(tabUpdatedListener);

  tabRemovedListener = (tabId) => {
    if (activeTabId.value === tabId) {
      activeTabId.value = null;
      activeUrl.value = null;
    }
  };
  browser.tabs.onRemoved.addListener(tabRemovedListener);

  unwatchStorage = storage.watch<Record<string, TabState>>(
    STORAGE_KEYS.TAB_STATES,
    (newVal) => {
      if (activeTabId.value == null || !newVal) return;
      const state = newVal[String(activeTabId.value)];
      if (!state) return;
      // 只在 URL 匹配时应用持久化状态，跨导航的旧状态会被 applyState 内部丢弃
      if (state.url && activeUrl.value && state.url !== activeUrl.value) {
        return;
      }
      applyState(state);
    }
  );

  await handleActiveTabChanged();
});

onUnmounted(() => {
  if (tickTimer) clearInterval(tickTimer);
  if (messageListener) browser.runtime.onMessage.removeListener(messageListener);
  if (tabActivatedListener) browser.tabs.onActivated.removeListener(tabActivatedListener);
  if (tabUpdatedListener) browser.tabs.onUpdated.removeListener(tabUpdatedListener);
  if (tabRemovedListener) browser.tabs.onRemoved.removeListener(tabRemovedListener);
  if (unwatchStorage) unwatchStorage();
});
</script>

<template>
  <div class="container">
    <el-card class="box-card header-card" shadow="hover">
      <div class="header">
        <el-icon :size="24" color="#409eff"><Monitor /></el-icon>
        <span class="title">3024 监测助手</span>
      </div>
    </el-card>

    <el-card
      class="box-card status-card"
      shadow="always"
      :class="{ found: status, 'not-found': !status, restricted: isRestricted }"
    >
      <template #header>
        <div class="card-header">
          <span>当前状态</span>
          <el-tag :type="isRestricted ? 'warning' : status ? 'success' : 'info'" effect="dark">
            {{ isRestricted ? '不支持' : status ? '已锁定' : '监测中' }}
          </el-tag>
        </div>
      </template>
      <div class="status-content">
        <el-icon :size="48" :color="loading ? '#409eff' : isRestricted ? '#e6a23c' : status ? '#67c23a' : '#909399'">
          <Loading v-if="loading" />
          <CircleCheckFilled v-else-if="status" />
          <WarningFilled v-else />
        </el-icon>
        <div class="status-text">
          <template v-if="isRestricted">当前页面不支持监测</template>
          <template v-else-if="loading">扫描中...</template>
          <template v-else-if="status">已点击3024</template>
          <template v-else>未点击3024</template>
        </div>
        <div class="status-desc">
          <template v-if="isRestricted">浏览器内置页面无法注入脚本</template>
          <template v-else-if="loading">正在扫描页面</template>
          <template v-else-if="status">目标元素已定位并高亮显示</template>
          <template v-else>每30秒自动重新扫描页面</template>
        </div>
        <div class="countdown-wrapper">
          <div v-if="!status && !loading && !isRestricted" class="countdown">
            <el-icon><Timer /></el-icon>
            <span class="countdown-text">下次扫描: {{ countdown }}秒</span>
          </div>
        </div>
      </div>
    </el-card>

    <div class="actions">
      <el-button
        type="primary"
        :loading="loading"
        :disabled="isRestricted"
        @click="manualRefresh"
        round
        size="large"
        class="action-btn"
      >
        <el-icon v-if="!loading"><Refresh /></el-icon>
        {{ loading ? '扫描中...' : '手动刷新状态' }}
      </el-button>
    </div>
  </div>
</template>

<style scoped>
.container {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  background-color: #f5f7fa;
  min-height: 400px;
}

.box-card {
  border-radius: 8px;
  border: none;
}

.header-card {
  background: white;
}

.header {
  display: flex;
  align-items: center;
  gap: 12px;
}

.title {
  font-size: 18px;
  font-weight: 600;
  color: #303133;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.status-card {
  flex: 1;
  transition: all 0.3s;
}

.status-card.found {
  border: 1px solid #e1f3d8;
  background: #f0f9eb;
}

.status-card.restricted {
  border: 1px solid #faecd8;
  background: #fdf6ec;
}

.status-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 0;
  gap: 16px;
}

.status-text {
  font-size: 24px;
  font-weight: bold;
  color: #303133;
}

.status-desc {
  font-size: 14px;
  color: #909399;
}

.countdown-wrapper {
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.countdown {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 8px 16px;
  background: #f0f2f5;
  border-radius: 6px;
  font-size: 14px;
  color: #606266;
}

.countdown-text {
  font-weight: 500;
  color: #409eff;
}

.actions {
  display: flex;
  justify-content: center;
}

.action-btn {
  width: 100%;
  box-shadow: 0 4px 12px rgba(64, 158, 255, 0.3);
}

.action-btn:hover:not(:disabled) {
  transform: translateY(-2px);
  box-shadow: 0 6px 16px rgba(64, 158, 255, 0.4);
}
</style>
