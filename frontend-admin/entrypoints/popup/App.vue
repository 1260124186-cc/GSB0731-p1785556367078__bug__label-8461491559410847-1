<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { ElMessage } from 'element-plus';
import { storage } from 'wxt/storage';
import { STORAGE_KEYS, MESSAGE_TYPES, SCAN_CONSTANTS } from '../../utils/constants';

const status = ref<boolean>(false);
const loading = ref<boolean>(false);
const countdown = ref<number>(SCAN_CONSTANTS.COUNTDOWN_SECONDS);

let countdownTimer: ReturnType<typeof setTimeout> | null = null;
let currentTabId: number | null = null;
let scanToken = 0;
let isAutoScanning = false;

function stopCountdown() {
  if (countdownTimer) {
    clearTimeout(countdownTimer);
    countdownTimer = null;
  }
}

function startCountdown() {
  stopCountdown();
  countdown.value = SCAN_CONSTANTS.COUNTDOWN_SECONDS;
  tick();
}

function tick() {
  if (countdown.value > 1) {
    countdown.value--;
    countdownTimer = setTimeout(tick, 1000);
  } else {
    countdown.value = 0;
    countdownTimer = null;
    void doAutoScan();
  }
}

function syncUiState(found: boolean) {
  status.value = found;
  if (found) {
    stopCountdown();
    loading.value = false;
  }
}

async function readStoredTabStatus(tabId: number): Promise<boolean> {
  try {
    const val = await storage.getItem<boolean>(STORAGE_KEYS.tabStatus(tabId));
    return !!val;
  } catch {
    return false;
  }
}

interface PopupMessage {
  type: string;
  found?: boolean;
  tabId?: number;
}

interface ScanResponse {
  found: boolean;
  tabId?: number;
}

async function queryContentScript(tabId: number, trigger: boolean): Promise<boolean | null> {
  try {
    const msgType = trigger ? MESSAGE_TYPES.TRIGGER_SCAN : MESSAGE_TYPES.GET_STATUS;
    const response = (await browser.tabs.sendMessage(tabId, {
      type: msgType,
      tabId,
    })) as ScanResponse | undefined;
    if (response && typeof response.found === 'boolean') {
      return response.found;
    }
  } catch {
    // content script not ready
  }
  return null;
}

async function ensureContentScript(tabId: number): Promise<boolean> {
  try {
    await browser.scripting?.executeScript?.({
      target: { tabId },
      files: ['content-scripts/content.js'],
    });
    return true;
  } catch {
    return false;
  }
}

function isInjectableUrl(url: string | undefined): boolean {
  if (!url) return false;
  if (url.startsWith('chrome://') || url.startsWith('chrome-extension://')) return false;
  if (url.startsWith('about:')) return false;
  return true;
}

async function checkStatus(silent = false): Promise<boolean> {
  const token = ++scanToken;
  loading.value = true;

  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !isInjectableUrl(tab.url)) {
      if (token === scanToken) {
        status.value = false;
        loading.value = false;
      }
      return false;
    }

    currentTabId = tab.id;

    // 1. Read stored status first for instant feedback
    const stored = await readStoredTabStatus(tab.id);
    if (token === scanToken) {
      status.value = stored;
    }

    // 2. Query content script (with retry)
    let result: boolean | null = null;
    let retries = SCAN_CONSTANTS.MAX_RETRIES;

    while (retries > 0 && result === null) {
      result = await queryContentScript(tab.id, true);
      if (result === null) {
        retries--;
        if (retries > 0) {
          await new Promise((r) => setTimeout(r, SCAN_CONSTANTS.RETRY_DELAY_MS));
        }
      }
    }

    // 3. Try injecting content script if failed
    if (result === null) {
      const injected = await ensureContentScript(tab.id);
      if (injected) {
        await new Promise((r) => setTimeout(r, 300));
        result = await queryContentScript(tab.id, true);
      }
    }

    if (token !== scanToken) return status.value;

    if (result !== null) {
      status.value = result;
      if (!silent) ElMessage.success('扫描完成');
    } else {
      // Cannot connect; fall back to stored value
      if (!silent) ElMessage.warning('无法连接到页面，使用缓存状态');
    }

    if (status.value) {
      stopCountdown();
    }

    return status.value;
  } catch (e) {
    console.error('获取状态失败', e);
    if (token === scanToken) {
      status.value = false;
      if (!silent) ElMessage.error('扫描失败');
    }
    return false;
  } finally {
    if (token === scanToken) {
      loading.value = false;
    }
  }
}

async function doAutoScan() {
  if (isAutoScanning) return;
  isAutoScanning = true;
  loading.value = true;

  const startTime = Date.now();
  const found = await checkStatus(true);
  const elapsed = Date.now() - startTime;

  if (elapsed < 1000) {
    await new Promise((r) => setTimeout(r, 1000 - elapsed));
  }

  loading.value = false;
  isAutoScanning = false;

  if (!found) {
    startCountdown();
  }
}

async function manualRefresh() {
  if (loading.value) return;
  stopCountdown();
  loading.value = true;

  const startTime = Date.now();
  await checkStatus(false);
  const elapsed = Date.now() - startTime;

  if (elapsed < 1000) {
    await new Promise((r) => setTimeout(r, 1000 - elapsed));
  }

  loading.value = false;
  if (!status.value) {
    startCountdown();
  }
}

async function handleTabSwitch() {
  stopCountdown();
  scanToken++;
  loading.value = true;

  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !isInjectableUrl(tab.url)) {
      currentTabId = tab?.id ?? null;
      status.value = false;
      loading.value = false;
      return;
    }

    currentTabId = tab.id;

    // Instantly load cached status for this tab
    const stored = await readStoredTabStatus(tab.id);
    status.value = stored;
    loading.value = false;

    if (stored) {
      // Already found in this tab; verify silently in background
      queryContentScript(tab.id, false).then((res) => {
        if (res !== null && currentTabId === tab.id) {
          status.value = res;
          if (!res) startCountdown();
        }
      });
    } else {
      // Not found — start countdown and do a triggered scan
      startCountdown();
      checkStatus(true).then((found) => {
        if (!found && currentTabId === tab.id) {
          stopCountdown();
          startCountdown();
        }
      });
    }
  } catch {
    loading.value = false;
    startCountdown();
  }
}

const messageListener = (message: unknown) => {
  const msg = message as PopupMessage;
  if (msg.type !== MESSAGE_TYPES.STATUS_CHANGED) return;
  if (msg.tabId != null && currentTabId != null && msg.tabId !== currentTabId) return;

  const newStatus = !!msg.found;
  syncUiState(newStatus);

  if (!newStatus && !countdownTimer && !loading.value && !isAutoScanning) {
    startCountdown();
  }
};

let tabUpdateListener: ((tabId: number, changeInfo: any) => void) | null = null;

onMounted(async () => {
  browser.runtime.onMessage.addListener(messageListener);
  browser.tabs.onActivated.addListener(handleTabSwitch);

  tabUpdateListener = (tabId: number, changeInfo: any) => {
    if (changeInfo.status === 'complete' && tabId === currentTabId) {
      handleTabSwitch();
    }
  };
  browser.tabs.onUpdated.addListener(tabUpdateListener);

  // Initial load: read stored status first for instant display
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id && isInjectableUrl(tab.url)) {
    currentTabId = tab.id;
    const stored = await readStoredTabStatus(tab.id);
    status.value = stored;
  }

  loading.value = true;
  await checkStatus(true);
  loading.value = false;

  if (!status.value) {
    startCountdown();
  }
});

onUnmounted(() => {
  browser.runtime.onMessage.removeListener(messageListener);
  browser.tabs.onActivated.removeListener(handleTabSwitch);
  if (tabUpdateListener) {
    browser.tabs.onUpdated.removeListener(tabUpdateListener);
  }
  stopCountdown();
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

    <el-card class="box-card status-card" shadow="always" :class="{ 'found': status, 'not-found': !status }">
      <template #header>
        <div class="card-header">
          <span>当前状态</span>
          <el-tag :type="status ? 'success' : 'info'" effect="dark">
            {{ status ? '已锁定' : '监测中' }}
          </el-tag>
        </div>
      </template>
      <div class="status-content">
        <el-icon :size="48" :color="loading ? '#409eff' : (status ? '#67c23a' : '#909399')">
          <Loading v-if="loading" />
          <CircleCheckFilled v-else-if="status" />
          <WarningFilled v-else />
        </el-icon>
        <div class="status-text">
          {{ loading ? '扫描中...' : (status ? '已点击3024' : '未点击3024') }}
        </div>
        <div class="status-desc">
          {{ loading ? '正在扫描页面' : (status ? '目标元素已定位并高亮显示' : '每30秒自动重新扫描页面') }}
        </div>
        <div class="countdown-wrapper">
          <div v-if="!status && !loading" class="countdown">
            <el-icon><Timer /></el-icon>
            <span class="countdown-text">下次扫描: {{ countdown }}秒</span>
          </div>
        </div>
      </div>
    </el-card>

    <div class="actions">
      <el-button type="primary" :loading="loading" @click="manualRefresh" round size="large" class="action-btn">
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

.action-btn:hover {
  transform: translateY(-2px);
  box-shadow: 0 6px 16px rgba(64, 158, 255, 0.4);
}
</style>
