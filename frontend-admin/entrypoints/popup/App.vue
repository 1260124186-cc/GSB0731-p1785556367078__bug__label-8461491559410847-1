<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { ElMessage } from 'element-plus';
import {
  MESSAGE_TYPES,
  SCAN_INTERVAL_SECONDS,
  type StatusPayload,
} from '../../utils/constants';
import { readTabStatus } from '../../utils/tab-status';

const status = ref<boolean>(false);
const loading = ref<boolean>(false);
// 倒计时由内容脚本驱动，popup 仅做展示；null 表示当前无待扫描。
const countdown = ref<number | null>(SCAN_INTERVAL_SECONDS);
// 当前 popup 关注的标签页 id，用于过滤广播，避免其它标签页状态串台。
let currentTabId: number | null = null;
let displayTimer: ReturnType<typeof setInterval> | null = null;

// 应用内容脚本返回的状态负载。
function applyPayload(payload: StatusPayload | null | undefined) {
  if (!payload || typeof payload.found !== 'boolean') return;
  status.value = payload.found;
  countdown.value = payload.found ? null : (payload.nextScanInSeconds ?? SCAN_INTERVAL_SECONDS);
}

// 本地展示用递减：仅平滑显示，倒计时结束的重扫由内容脚本负责，
// 归零后 popup 主动向内容脚本再取一次最新状态以保持同步。
function startDisplayTicker() {
  stopDisplayTicker();
  displayTimer = setInterval(() => {
    if (status.value || countdown.value === null) return;
    if (countdown.value > 0) {
      countdown.value--;
    }
    if (countdown.value <= 0) {
      // 内容脚本此刻应已自动重扫，拉取最新结果刷新展示。
      syncFromTab(true, false);
    }
  }, 1000);
}

function stopDisplayTicker() {
  if (displayTimer) {
    clearInterval(displayTimer);
    displayTimer = null;
  }
}

// 只接受当前标签页的广播，实现 popup 与 content script 状态同步。
const messageListener = (message: any) => {
  if (message?.type !== MESSAGE_TYPES.STATUS_CHANGED) return;
  if (currentTabId !== null && message.tabId !== currentTabId) return;
  applyPayload({ found: !!message.found, nextScanInSeconds: message.nextScanInSeconds ?? null });
  loading.value = false;
};

// 与当前标签页的内容脚本通信，读取或触发扫描。
// forceScan=true 时发送 TRIGGER_SCAN 强制扫描，否则发送 GET_STATUS 仅查询。
const syncFromTab = async (silent = false, forceScan = false) => {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });

    if (!tab?.id) {
      status.value = false;
      countdown.value = null;
      return;
    }
    currentTabId = tab.id;

    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) {
      status.value = false;
      countdown.value = null;
      if (!silent) ElMessage.warning('当前页面不支持监测');
      return;
    }

    // 优先读取该标签页的持久化状态，切换标签页时可立即恢复展示。
    try {
      const persisted = await readTabStatus(tab.id);
      if (persisted !== null) {
        status.value = persisted;
      }
    } catch (e) {
      // 忽略读取失败
    }

    const msgType = forceScan ? MESSAGE_TYPES.TRIGGER_SCAN : MESSAGE_TYPES.GET_STATUS;
    let payload: StatusPayload | null = null;
    let retries = 3;

    while (retries > 0 && !payload) {
      try {
        payload = await browser.tabs.sendMessage(tab.id, { type: msgType });
        break;
      } catch (e) {
        retries--;
        if (retries > 0) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
    }

    // 内容脚本未注入时尝试注入后重试。
    if (!payload) {
      try {
        await browser.scripting?.executeScript?.({
          target: { tabId: tab.id },
          files: ['content-scripts/content.js'],
        });
        await new Promise(resolve => setTimeout(resolve, 300));
        payload = await browser.tabs.sendMessage(tab.id, { type: msgType });
      } catch (e) {
        // 注入失败
      }
    }

    if (payload) {
      applyPayload(payload);
      if (!silent && forceScan) ElMessage.success('扫描完成');
    } else {
      status.value = false;
      countdown.value = null;
      if (!silent) ElMessage.warning('无法连接到页面');
    }
  } catch (e) {
    console.error('获取状态失败', e);
    status.value = false;
    countdown.value = null;
    if (!silent) ElMessage.error('扫描失败');
  }
};

// 手动刷新：强制触发一次扫描。
const manualRefresh = async () => {
  if (loading.value) return;
  loading.value = true;
  const startTime = Date.now();
  await syncFromTab(false, true);
  const elapsed = Date.now() - startTime;
  if (elapsed < 1000) {
    await new Promise(resolve => setTimeout(resolve, 1000 - elapsed));
  }
  loading.value = false;
};

// 切换/更新标签页时重新同步。
const handleTabChange = async () => {
  loading.value = true;
  await syncFromTab(true, false);
  loading.value = false;
};

let tabUpdateListener: ((tabId: number, changeInfo: any) => void) | null = null;

onMounted(async () => {
  browser.runtime.onMessage.addListener(messageListener);
  browser.tabs.onActivated.addListener(handleTabChange);

  tabUpdateListener = (_tabId: number, changeInfo: any) => {
    if (changeInfo.status === 'complete') {
      handleTabChange();
    }
  };
  browser.tabs.onUpdated.addListener(tabUpdateListener);

  loading.value = true;
  await syncFromTab(true, false);
  loading.value = false;

  startDisplayTicker();
});

onUnmounted(() => {
  browser.runtime.onMessage.removeListener(messageListener);
  browser.tabs.onActivated.removeListener(handleTabChange);
  if (tabUpdateListener) {
    browser.tabs.onUpdated.removeListener(tabUpdateListener);
  }
  stopDisplayTicker();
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
        <!-- 固定高度区域，防止布局跳动 -->
        <div class="countdown-wrapper">
          <div v-if="!status && !loading && countdown !== null" class="countdown">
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
