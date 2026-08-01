<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { ElMessage } from 'element-plus';
import { MESSAGE_TYPES } from '../../utils/constants';

const status = ref<boolean>(false);
const loading = ref<boolean>(false);
const countdown = ref<number>(30);
const activeTabId = ref<number | null>(null); // 当前激活标签页，用于过滤状态广播
let countdownTimer: ReturnType<typeof setTimeout> | null = null;

// 倒计时递减
function tick() {
  if (countdown.value > 1) {
    countdown.value--;
    countdownTimer = setTimeout(tick, 1000);
  } else {
    countdown.value = 0;
    doAutoScan();
  }
}

// 启动倒计时
function startCountdown() {
  stopCountdown();
  countdown.value = 30;
  countdownTimer = setTimeout(tick, 1000);
}

// 停止倒计时
function stopCountdown() {
  if (countdownTimer) {
    clearTimeout(countdownTimer);
    countdownTimer = null;
  }
}

// 自动扫描
async function doAutoScan() {
  loading.value = true;
  // 最少显示1秒loading
  const startTime = Date.now();
  await checkStatus(true);
  const elapsed = Date.now() - startTime;
  if (elapsed < 1000) {
    await new Promise(resolve => setTimeout(resolve, 1000 - elapsed));
  }
  loading.value = false;

  if (!status.value) {
    startCountdown();
  }
}

// 恢复指定标签页的持久化状态（切换标签页/打开 popup 时避免结果丢失）
const restoreTabStatus = async (tabId: number) => {
  try {
    const resp: any = await browser.runtime.sendMessage({ type: MESSAGE_TYPES.GET_TAB_STATUS, tabId });
    if (resp && typeof resp.found === 'boolean') {
      status.value = resp.found;
    }
  } catch (e) {
    // background 未就绪时忽略，后续扫描会校正
  }
};

// 监听来自 background 的实时状态更新
const messageListener = (message: any) => {
  if (message.type === MESSAGE_TYPES.STATUS_CHANGED) {
    // 只采纳当前激活标签页的状态，忽略其他标签页的广播
    if (activeTabId.value != null && message.tabId !== activeTabId.value) return;
    const newStatus = !!message.found;
    status.value = newStatus;
    if (newStatus) {
      stopCountdown();
      loading.value = false;
    } else if (!countdownTimer && !loading.value) {
      startCountdown();
    }
  }
};

// 检查状态函数
const checkStatus = async (silent = false) => {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });

    if (!tab?.id) {
      activeTabId.value = null;
      status.value = false;
      return;
    }

    activeTabId.value = tab.id;

    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) {
      status.value = false;
      return;
    }

    let retries = 3;
    let success = false;

    while (retries > 0 && !success) {
      try {
        const response: any = await browser.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.TRIGGER_SCAN });
        if (response && typeof response.found === 'boolean') {
          status.value = response.found;
          success = true;
          if (!silent) {
            ElMessage.success('扫描完成');
          }
        }
        break;
      } catch (e: any) {
        retries--;
        if (retries > 0) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
    }

    // 尝试注入 content script
    if (!success) {
      try {
        await browser.scripting?.executeScript?.({
          target: { tabId: tab.id },
          files: ['content-scripts/content.js']
        });
        await new Promise(resolve => setTimeout(resolve, 300));
        const response: any = await browser.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.TRIGGER_SCAN });
        if (response && typeof response.found === 'boolean') {
          status.value = response.found;
          success = true;
          if (!silent) {
            ElMessage.success('扫描完成');
          }
        }
      } catch (e) {
        // 注入失败
      }
    }

    if (!success) {
      status.value = false;
      if (!silent) {
        ElMessage.warning('无法连接到页面');
      }
    }

    if (status.value) {
      stopCountdown();
    }
  } catch (e) {
    console.error('获取状态失败', e);
    status.value = false;
    if (!silent) {
      ElMessage.error('扫描失败');
    }
  }
};

// 手动刷新
const manualRefresh = async () => {
  if (loading.value) return;
  stopCountdown();
  loading.value = true;
  // 最少显示1秒loading
  const startTime = Date.now();
  await checkStatus(false);
  const elapsed = Date.now() - startTime;
  if (elapsed < 1000) {
    await new Promise(resolve => setTimeout(resolve, 1000 - elapsed));
  }
  loading.value = false;
  if (!status.value) {
    startCountdown();
  }
};

// 监听标签页切换
const handleTabChange = async () => {
  stopCountdown();
  loading.value = true;
  // 先查询激活标签页并恢复其持久化状态，避免切换后结果丢失/闪动
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  activeTabId.value = tab?.id ?? null;
  if (activeTabId.value != null) {
    await restoreTabStatus(activeTabId.value);
  }
  // 再触发一次真实扫描校正状态
  await checkStatus(true);
  loading.value = false;
  if (!status.value) {
    startCountdown();
  }
};

let tabUpdateListener: ((tabId: number, changeInfo: any) => void) | null = null;

onMounted(async () => {
  browser.runtime.onMessage.addListener(messageListener);
  browser.tabs.onActivated.addListener(handleTabChange);

  tabUpdateListener = (tabId: number, changeInfo: any) => {
    // 只关心当前激活标签页的加载完成事件
    if (changeInfo.status === 'complete' && tabId === activeTabId.value) {
      handleTabChange();
    }
  };
  browser.tabs.onUpdated.addListener(tabUpdateListener);

  loading.value = true;
  // 先恢复当前标签页的持久化状态，再扫描校正
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  activeTabId.value = tab?.id ?? null;
  if (activeTabId.value != null) {
    await restoreTabStatus(activeTabId.value);
  }
  await checkStatus(true);
  loading.value = false;

  if (!status.value) {
    startCountdown();
  }
});

onUnmounted(() => {
  browser.runtime.onMessage.removeListener(messageListener);
  browser.tabs.onActivated.removeListener(handleTabChange);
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
        <!-- 固定高度区域，防止布局跳动 -->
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
