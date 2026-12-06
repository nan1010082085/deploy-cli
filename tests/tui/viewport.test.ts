import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { h, type Component } from 'vue';
import { createApp } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';

// App 级锚的 core 依赖 mock（口径同 tests/tui/help.test.ts：杜绝真实 config 读取与 docker spawn）
const mockDocker = vi.hoisted(() => ({
  rows: [] as { id: string; name: string; image: string; state: string; status: string; ports: string }[],
  removeCalls: [] as string[],
}));
vi.mock('../../src/core/config', () => ({
  loadConfig: () => ({ servers: [], tunnels: [], projects: [] }),
  saveConfig: () => {},
  expandPath: (p: string) => p,
}));
vi.mock('../../src/core/docker', () => ({
  createDocker: () => ({
    listContainers: async () => mockDocker.rows,
    logs: async (_name: string, o?: { follow?: boolean; signal?: AbortSignal }) => {
      // 长连跟随：abort 时以 code 130 落定（core/exec abort 语义），否则立即返回
      const signal = o?.signal;
      if (o?.follow === true && signal !== undefined) {
        return new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ code: 130, stdout: '', stderr: '' }), { once: true }),
        );
      }
      return { code: 0, stdout: '', stderr: '' };
    },
    composeUp: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeDown: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeBuild: async () => ({ code: 0, stdout: '', stderr: '' }),
    restart: async () => ({ code: 0, stdout: '', stderr: '' }),
    stop: async () => ({ code: 0, stdout: '', stderr: '' }),
    remove: async (name: string) => {
      mockDocker.removeCalls.push(name);
      return { code: 0, stdout: '', stderr: '' };
    },
  }),
}));

import App from '../../src/tui/App.vue';
import ContainersPanel from '../../src/tui/components/ContainersPanel.vue';
import { listWindow } from '../../src/tui/composables/useListWindow';
import { useLogs } from '../../src/tui/composables/useLogs';
import type { ContainerRowVm } from '../../src/tui/composables/useContainers';

/** 以包装根组件带 props 挂载（口径同 tests/tui/panels.test.ts） */
async function mountWithProps(root: Component, props: Record<string, unknown>) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let frame = '';
  const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
  const app = createApp({ setup: () => () => h(root, props) });
  bridge.mount(app, { stdin, stdout, color: false });
  await app.waitUntilRenderFlush();
  return {
    app,
    write: (data: string) => bridge.writeInput(data),
    frame: () => frame,
  };
}

/** N 行容器夹具（名称短于 NAME 列宽 20，截断不影响断言） */
function manyRows(n: number): ContainerRowVm[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `id-${i}`,
    name: `deploy-cli-test-c-${String(i).padStart(2, '0')}`,
    image: 'nginx:alpine',
    state: 'running',
    status: 'Up',
    ports: '',
  }));
}

/** 挂载完整 App（App 级锚用：等价生产机 19 容器场景） */
async function mountApp() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let frame = '';
  const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
  const app = createApp(App);
  bridge.mount(app, { stdin, stdout, color: false });
  await app.waitUntilRenderFlush();
  return {
    app,
    write: (data: string) => bridge.writeInput(data),
    frame: () => frame,
  };
}

beforeEach(() => {
  useLogs().clear();
});

describe('M2-T8 评审修复（R23）：小视口长列表下的确认弹窗与选中可见性', () => {
  it('【Critical 锚】30 行列表：x 确认弹窗内容可读（⚠/目标全名/[y]/[n] 三行均渲染，不被列表挤压）', async () => {
    const rows = manyRows(30);
    const { write, frame } = await mountWithProps(ContainersPanel, {
      rows,
      onRemove: () => {},
    });

    await write('x');
    const out = frame();

    // 弹窗三行内容必须可见——修复前长列表把弹窗 Box 挤压至内容全空白（生产机 19 容器实测）
    expect(out).toContain('⚠ 确认操作');
    expect(out).toContain('将停止并强制删除容器 deploy-cli-test-c-00？'); // 目标全名
    expect(out).toContain('[y] 确认 / [n] 取消');

    await write('n'); // 收尾取消：释放 useModalGate（模块级闸，挂载不卸载会泄漏到后续用例）
  });

  it('【Critical 锚】30 行列表：j/k 选中可移至末行且选中行始终可见（截断渲染+窗口跟随，不漂出可视区）', async () => {
    const rows = manyRows(30);
    const { write, frame } = await mountWithProps(ContainersPanel, {
      rows,
      onRemove: () => {},
    });

    for (let i = 0; i < 29; i++) await write('j'); // 选中末行 deploy-cli-test-c-29
    const out = frame();

    expect(out).toContain('deploy-cli-test-c-29'); // 选中行渲染在帧内
    expect(out).toMatch(/> deploy-cli-test-c-29/); // 选中标记贴选中行
    expect(out).toContain('deploy-cli-test-c-28'); // 窗口邻近行同显（非孤行）
  });

  it('【Critical 锚】30 行列表：选中末行后 x 弹窗目标=末行（窗口跟随不改挂起目标）', async () => {
    const rows = manyRows(30);
    const removed: string[] = [];
    const { write, frame } = await mountWithProps(ContainersPanel, {
      rows,
      onRemove: (name: string) => removed.push(name),
    });

    for (let i = 0; i < 29; i++) await write('j');
    await write('x');
    expect(frame()).toContain('将停止并强制删除容器 deploy-cli-test-c-29？');
    await write('y');
    expect(removed).toEqual(['deploy-cli-test-c-29']);
  });

  it('【Critical 锚·App 级】模拟生产 19+ 容器：Containers x 确认弹窗内容可读、目标全名可见、n 取消零动作', async () => {
    mockDocker.rows = manyRows(20).map((r) => ({
      id: r.id,
      name: r.name,
      image: r.image,
      state: 'running',
      status: 'Up 1 minute',
      ports: '',
    }));
    mockDocker.removeCalls.length = 0;
    try {
      const { app, write, frame } = await mountApp();
      await write('2'); // Containers 面板（20 行）
      await app.waitUntilRenderFlush();
      await write('x');
      await app.waitUntilRenderFlush();

      const out = frame();
      expect(out).toContain('⚠ 确认操作');
      expect(out).toContain('将停止并强制删除容器 deploy-cli-test-c-00？'); // 目标全名可见（生产机 19 容器场景的回归闸）
      expect(out).toContain('[y] 确认 / [n] 取消');

      await write('n'); // 取消零动作
      await app.waitUntilRenderFlush();
      expect(frame()).not.toContain('⚠ 确认操作');
      expect(mockDocker.removeCalls).toEqual([]);
    } finally {
      mockDocker.rows = [];
    }
  });

  it('日志跟随停止键（⚙ polish #7）：l 开始跟随，再按 l 停止（App 接线贯穿 abort）', async () => {
    mockDocker.rows = manyRows(1);
    useLogs().clear();
    try {
      const { app, write, frame } = await mountApp();
      await write('2'); // Containers 面板
      await app.waitUntilRenderFlush();

      await write('l'); // 开始跟随
      await app.waitUntilRenderFlush();
      expect(frame()).toContain('日志跟随中: deploy-cli-test-c-00');

      await write('l'); // 再按 l = 停止跟随
      await app.waitUntilRenderFlush();
      await app.waitUntilRenderFlush();
      expect(frame()).not.toContain('日志跟随中');
      expect(useLogs().logs.value.map((l) => l.message)).toContain('已停止跟随容器日志: deploy-cli-test-c-00');
    } finally {
      mockDocker.rows = [];
    }
  });

  it('listWindow 纯函数：窗口跟随选中且恒含选中；容量内不裁剪', () => {
    // 容量内：全量渲染
    expect(listWindow(5, 0, 12)).toEqual({ start: 0, end: 5 });
    expect(listWindow(5, 4, 12)).toEqual({ start: 0, end: 5 });
    // 超容量：窗口居中跟随，边界收敛
    expect(listWindow(30, 0, 12)).toEqual({ start: 0, end: 12 });
    expect(listWindow(30, 29, 12)).toEqual({ start: 18, end: 30 });
    const mid = listWindow(30, 15, 12);
    expect(mid.start).toBeLessThanOrEqual(15);
    expect(mid.end).toBeGreaterThan(15);
    // 任意选中恒在窗内
    for (let sel = 0; sel < 30; sel++) {
      const w = listWindow(30, sel, 12);
      expect(w.start).toBeLessThanOrEqual(sel);
      expect(w.end).toBeGreaterThan(sel);
    }
    // sel 越界（行刷新收缩）：按边界收敛，窗口仍含收敛后选中
    expect(listWindow(25, 29, 12)).toEqual({ start: 13, end: 25 });
    expect(listWindow(25, -3, 12)).toEqual({ start: 0, end: 12 });
  });
});
