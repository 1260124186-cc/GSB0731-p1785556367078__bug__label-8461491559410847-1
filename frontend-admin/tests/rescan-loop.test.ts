import { describe, it, expect } from 'vitest';
import { RescanController } from '../utils/monitor-core';
import type { StatusPayload } from '../utils/constants';

// 手动调度器：把定时器排队，可控地逐轮"到点"，用于精确断言循环重扫行为。
function createManualScheduler() {
  let handleSeq = 1;
  const jobs = new Map<number, () => void>();
  let clock = 0;

  return {
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
    setTimer: (cb: () => void) => {
      const handle = handleSeq++ as unknown as ReturnType<typeof setTimeout>;
      jobs.set(handle as unknown as number, cb);
      return handle;
    },
    clearTimer: (handle: ReturnType<typeof setTimeout>) => {
      jobs.delete(handle as unknown as number);
    },
    // 触发当前唯一挂起的定时器（模拟倒计时到点）。
    fireNext: () => {
      const entries = [...jobs.entries()];
      expect(entries.length, '应恰好有一个挂起的重扫定时器').toBe(1);
      const [handle, cb] = entries[0];
      jobs.delete(handle);
      cb();
    },
    pendingCount: () => jobs.size,
  };
}

describe('RescanController 循环重扫', () => {
  it('目标持续未命中时，每一轮倒计时结束都会重新排队，形成持续循环', () => {
    const scheduler = createManualScheduler();
    const payloads: StatusPayload[] = [];
    let found = false; // 始终未命中

    const controller = new RescanController(
      () => found,
      (_f, payload) => payloads.push(payload),
      {
        intervalMs: 30000,
        now: scheduler.now,
        setTimer: scheduler.setTimer,
        clearTimer: scheduler.clearTimer,
      }
    );

    // 首次未命中 -> 应排队第一轮
    controller.reconcile(false);
    expect(controller.found).toBe(false);
    expect(scheduler.pendingCount()).toBe(1);
    expect(controller.nextScanInSeconds()).toBe(30);

    // 连续走 5 轮，每轮到点后仍未命中，应始终重新排队（回归 bug：原实现只跑一轮）
    for (let round = 0; round < 5; round++) {
      scheduler.advance(30000);
      scheduler.fireNext();
      expect(scheduler.pendingCount(), `第 ${round + 1} 轮后应重新排队`).toBe(1);
      expect(controller.found).toBe(false);
    }

    // 每轮都上报一次未命中状态，倒计时秒数稳定为 30
    expect(payloads.length).toBe(6); // 初始 + 5 轮
    expect(payloads.every((p) => p.found === false)).toBe(true);
    expect(payloads.every((p) => p.nextScanInSeconds === 30)).toBe(true);
  });

  it('命中后停止倒计时，nextScanInSeconds 归为 null', () => {
    const scheduler = createManualScheduler();
    let found = false;
    const controller = new RescanController(() => found, () => {}, {
      intervalMs: 30000,
      now: scheduler.now,
      setTimer: scheduler.setTimer,
      clearTimer: scheduler.clearTimer,
    });

    controller.reconcile(false);
    expect(scheduler.pendingCount()).toBe(1);

    // 下一轮命中
    found = true;
    scheduler.advance(30000);
    scheduler.fireNext();

    expect(controller.found).toBe(true);
    expect(scheduler.pendingCount()).toBe(0);
    expect(controller.nextScanInSeconds()).toBeNull();
    expect(controller.getPayload()).toEqual({ found: true, nextScanInSeconds: null });
  });
});
