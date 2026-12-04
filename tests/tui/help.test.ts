import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { h, type Component } from 'vue';
import { createApp, renderToString } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';

// App 挂载 mock（口径同 tests/tui/smoke.test.ts：core 依赖全 mock，杜绝真实 config 读取与 docker spawn）
const mockConfig = vi.hoisted(() => ({
  current: {
    servers: [],
    tunnels: [],
    projects: [] as { name: string; path: string; deployDir: string }[],
  },
}));
vi.mock('../../src/core/config', () => ({
  loadConfig: () => mockConfig.current,
  saveConfig: () => {},
  expandPath: (p: string) => p,
}));
vi.mock('../../src/core/docker', () => ({
  createDocker: () => ({
    listContainers: async () => [],
    logs: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeUp: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeDown: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeBuild: async () => ({ code: 0, stdout: '', stderr: '' }),
    restart: async () => ({ code: 0, stdout: '', stderr: '' }),
    stop: async () => ({ code: 0, stdout: '', stderr: '' }),
    remove: async () => ({ code: 0, stdout: '', stderr: '' }),
  }),
}));

import App from '../../src/tui/App.vue';
import ProjectsPanel from '../../src/tui/components/ProjectsPanel.vue';
import ContainersPanel from '../../src/tui/components/ContainersPanel.vue';
import TunnelsPanel from '../../src/tui/components/TunnelsPanel.vue';
import OutputPanel from '../../src/tui/components/OutputPanel.vue';
import {
  OVERLAY_KEY_HINTS,
  PANEL_IDS,
  PANEL_KEY_HINTS,
  PANEL_TITLES,
} from '../../src/tui/composables/useKeymap';
import { useLogs } from '../../src/tui/composables/useLogs';
import { type ProjectRowVm } from '../../src/tui/composables/useProjects';
import type { LogEntry, TunnelState } from '../../src/types';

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

/** 挂载完整 App（帮助/状态栏在 App 壳层） */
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
  mockConfig.current.projects = [];
});

// ---------- 帮助浮层（?）：快捷键表完整性（T8 与实际键位逐一核对的表文面） ----------

describe('tui 帮助浮层（?）快捷键表', () => {
  it('? 打开：全局 + 六面板 + 浮层/弹窗三段表文完整，再按 ? 关闭', async () => {
    const { write, frame } = await mountApp();
    await write('?');
    const out = frame();

    expect(out).toContain('快捷键帮助');
    // 全局键
    expect(out).toContain('全局: 1-6 切换面板 · q 退出（停全部隧道） · ? 打开/关闭帮助');
    // 六面板逐面板键位（序号 + 标题 + 动作键，同源 PANEL_KEY_HINTS）
    for (let i = 0; i < PANEL_IDS.length; i++) {
      const id = PANEL_IDS[i]!;
      expect(out).toContain(`${i + 1} ${PANEL_TITLES[id]}: ${PANEL_KEY_HINTS[id]}`);
    }
    // 浮层/弹窗键位（同源 OVERLAY_KEY_HINTS；80 列下长行折行，去框线/空白后比对）
    const flat = (s: string) => s.replace(/[│|]/g, '').replace(/\s+/g, '');
    const flatOut = flat(out);
    for (const item of Object.values(OVERLAY_KEY_HINTS)) {
      expect(flatOut).toContain(flat(`${item.label}: ${item.keys}`));
    }

    await write('?');
    expect(frame()).not.toContain('快捷键帮助');
  });

  it('控制者枚举键逐一在表（n/d/r/s/x/a/l/g/G/1-6/q/?）', async () => {
    const { write, frame } = await mountApp();
    await write('?');
    const out = frame();

    for (const documented of [
      'n 新建', // Projects
      'd 部署', // Projects
      'r 脚本', // Projects
      's 启动', // Tunnels
      'x 停止', // Tunnels
      'a 全部启动', // Tunnels
      'l 日志', // Containers
      'g/G 到顶/底', // Output
      '1-6 切换面板',
      'q 退出',
      '? 打开/关闭帮助',
    ]) {
      expect(out).toContain(documented);
    }
  });
});

// ---------- 状态栏（T8 完善）：全局键常驻 + 上下文动作键 ----------

describe('tui 状态栏上下文键位', () => {
  it('全局键常驻 + 当前面板动作键（随 1-6 切换联动）', async () => {
    const { write, frame } = await mountApp();

    expect(frame()).toContain('1-6 切换面板 · q 退出'); // 全局键常驻
    expect(frame()).toContain(PANEL_KEY_HINTS.projects); // 默认面板 Projects

    await write('5');
    expect(frame()).toContain(PANEL_KEY_HINTS.tunnels);
    expect(frame()).toContain('5. Tunnels 隧道');

    await write('2');
    expect(frame()).toContain(PANEL_KEY_HINTS.containers);
  });

  it('脚本浮层打开时状态栏切浮层键位（防过期面板 hint），Esc 后复原', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    mkdirSync(resolve(dir, 'deploy'));
    writeFileSync(resolve(dir, 'deploy', 'hello.sh'), 'echo hi\n', 'utf-8');
    mockConfig.current.projects = [{ name: 'deploy-cli-test', path: dir, deployDir: 'deploy' }];
    try {
      const { app, write, frame } = await mountApp();
      await write('r'); // Projects 项目动作：开脚本浮层
      await app.waitUntilRenderFlush();
      expect(frame()).toContain(OVERLAY_KEY_HINTS.scripts.keys);

      await write('\x1b'); // Esc 关浮层
      await app.waitUntilRenderFlush();
      expect(frame()).toContain(PANEL_KEY_HINTS.projects);
    } finally {
      mockConfig.current.projects = [];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('创建向导打开时状态栏切向导键位，esc 关闭后复原；帮助开关态显示 [?] 关闭帮助', async () => {
    const { app, write, frame } = await mountApp();
    await write('?');
    expect(frame()).toContain('[?] 关闭帮助');
    await write('?');

    await write('n'); // Projects n：开创建向导
    await app.waitUntilRenderFlush();
    expect(frame()).toContain(OVERLAY_KEY_HINTS.wizard.keys);

    await write('\x1b'); // 向导第 1 步 esc：退出向导
    await app.waitUntilRenderFlush();
    expect(frame()).toContain(PANEL_KEY_HINTS.projects);
    expect(frame()).not.toContain(OVERLAY_KEY_HINTS.wizard.keys);
  });
});

// ---------- 表-实一致行为锚（枚举键逐一核对：表文键位 → 实际 handler 行为） ----------
// 其余键位既有锚：j/k 各面板选中（panels/tunnels/scripts.test）、f 刷新（panels/status/tunnels 测试）、
// y/n/enter/escape 确认弹窗（panels.test ConfirmModal）、Enter/p/Esc 脚本浮层（scripts.test）。

describe('快捷键表-实际键位逐一核对（枚举键行为锚）', () => {
  const PROJECTS: ProjectRowVm[] = [
    { name: 'proj-a', path: '/srv/proj-a', type: 'compose', error: undefined },
    { name: 'proj-b', path: '/srv/proj-b', type: 'image', error: undefined },
  ];

  it('Projects n 新建 / d 部署 / r 脚本 → create/deploy/scripts 事件（表文 footer 同源可见）', async () => {
    expect(PANEL_KEY_HINTS.projects).toContain('n 新建');
    expect(PANEL_KEY_HINTS.projects).toContain('d 部署');
    expect(PANEL_KEY_HINTS.projects).toContain('r 脚本');

    const created: number[] = [];
    const deployed: string[] = [];
    const scripted: string[] = [];
    const { write, frame } = await mountWithProps(ProjectsPanel, {
      rows: PROJECTS,
      onCreate: () => created.push(1),
      onDeploy: (name: string) => deployed.push(name),
      onScripts: (name: string) => scripted.push(name),
    });
    expect(frame()).toContain(PANEL_KEY_HINTS.projects); // footer 与表同源

    await write('n');
    await write('d');
    await write('r');
    await write('j');
    await write('d');

    expect(created).toEqual([1]);
    expect(deployed).toEqual(['proj-a', 'proj-b']);
    expect(scripted).toEqual(['proj-a']);
  });

  it('Tunnels s 启动 / a 全部启动直执行、x 停止经确认才发（表文 footer 同源可见）', async () => {
    expect(PANEL_KEY_HINTS.tunnels).toContain('s 启动');
    expect(PANEL_KEY_HINTS.tunnels).toContain('x 停止（确认）');
    expect(PANEL_KEY_HINTS.tunnels).toContain('a 全部启动');

    const rows: TunnelState[] = [
      { name: 'web', server: 'srv', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, autoStart: true, status: 'stopped' },
      { name: 'db', server: 'srv', localPort: 3307, remoteHost: '127.0.0.1', remotePort: 3306, autoStart: false, status: 'stopped' },
    ];
    const started: string[] = [];
    const stopped: string[] = [];
    let startAll = 0;
    const { write, frame } = await mountWithProps(TunnelsPanel, {
      rows,
      onStart: (name: string) => started.push(name),
      onStop: (name: string) => stopped.push(name),
      onStartAll: () => startAll++,
    });
    expect(frame()).toContain(PANEL_KEY_HINTS.tunnels); // footer 与表同源

    await write('s');
    await write('x'); // 停止需确认（R21）
    expect(frame()).toContain('确认停止隧道');
    await write('y');
    await write('a');

    expect(started).toEqual(['web']);
    expect(stopped).toEqual(['web']);
    expect(startAll).toBe(1);
  });

  it('Containers l 日志 → logs 事件（表文 footer 同源可见）', async () => {
    expect(PANEL_KEY_HINTS.containers).toContain('l 日志');

    const wanted: string[] = [];
    const { write, frame } = await mountWithProps(ContainersPanel, {
      rows: [{ id: 'c1', name: 'web-1', image: 'nginx:alpine', state: 'running', status: 'Up', ports: '' }],
      onLogs: (name: string) => wanted.push(name),
    });
    expect(frame()).toContain(PANEL_KEY_HINTS.containers); // footer 与表同源

    await write('l');
    expect(wanted).toEqual(['web-1']);
  });

  it('Output g/G 到顶/底（表文 footer 同源可见）', async () => {
    expect(PANEL_KEY_HINTS.output).toContain('g/G 到顶/底');

    const logs: LogEntry[] = Array.from({ length: 60 }, (_, i) => ({
      time: '00:00:00',
      level: 'info',
      message: `日志行 ${String(i + 1).padStart(3, '0')}`,
    }));
    const { write, frame } = await mountWithProps(OutputPanel, { logs });
    expect(frame()).toContain(PANEL_KEY_HINTS.output); // footer 与表同源

    await write('g');
    expect(frame()).toContain('日志行 001');
    await write('G');
    expect(frame()).toContain('日志行 060');
  });

  it('帮助表文与 dispatchKey 全局路由同源核对：1-6/q/?（renderToString 亦含全局键行）', async () => {
    const out = renderToString(App, { width: 120 });
    expect(out).toContain('1-6 切换面板');
    expect(out).toContain('q 退出');
    expect(out).toContain('[?] 帮助');
  });
});
