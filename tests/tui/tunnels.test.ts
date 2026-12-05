import { describe, it, expect, beforeEach } from 'vitest';
import { PassThrough } from 'node:stream';
import { h, type Component } from 'vue';
import { createApp } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
import TunnelsPanel from '../../src/tui/components/TunnelsPanel.vue';
import { useTunnels } from '../../src/tui/composables/useTunnels';
import { useLogs } from '../../src/tui/composables/useLogs';
import type { TunnelEvent, TunnelManager, TunnelStatus } from '../../src/core/tunnel';
import { createTunnelManager } from '../../src/core/tunnel';
import type { AppConfig, TunnelState } from '../../src/types';

// ---------- 公共测试夹具：fake TunnelManager（合同=core/tunnel.ts 注释） ----------

function makeRows(): TunnelState[] {
  return [
    { name: 'web', server: 'srv', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, autoStart: true, status: 'stopped' },
    { name: 'db', server: 'srv', localPort: 3307, remoteHost: '127.0.0.1', remotePort: 3306, autoStart: false, status: 'stopped' },
    { name: 'ghost', server: 'missing', localPort: 9999, remoteHost: '127.0.0.1', remotePort: 1, autoStart: false, status: 'stopped' },
  ];
}

function configOf(): AppConfig {
  return {
    servers: [{ name: 'srv', host: '10.0.0.1', port: 22, username: 'root', password: 'pw' }],
    tunnels: [
      { name: 'web', server: 'srv', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, autoStart: true },
      { name: 'db', server: 'srv', localPort: 3307, remoteHost: '127.0.0.1', remotePort: 3306, autoStart: false },
      { name: 'ghost', server: 'missing', localPort: 9999, remoteHost: '127.0.0.1', remotePort: 1, autoStart: false },
    ],
    projects: [],
  };
}

interface FakeManager extends TunnelManager {
  calls: { start: string[]; stop: string[]; stopAll: number; autoStart: number };
  emit(event: TunnelEvent): void;
  rows: TunnelState[];
}

function fakeManager(rows: TunnelState[], opts: { startErrors?: Record<string, string> } = {}): FakeManager {
  const handlers = new Set<(event: TunnelEvent) => void>();
  const calls = { start: [] as string[], stop: [] as string[], stopAll: 0, autoStart: 0 };
  const api: FakeManager = {
    calls,
    rows,
    emit(event) {
      for (const handler of [...handlers]) handler(event);
    },
    async start(name) {
      calls.start.push(name);
      const failure = opts.startErrors?.[name];
      const row = rows.find((r) => r.name === name);
      if (failure !== undefined) {
        if (row) {
          row.status = 'error';
          row.message = failure;
        }
        throw new Error(failure);
      }
      if (row) {
        row.status = 'running';
        row.message = undefined;
      }
    },
    stop(name) {
      calls.stop.push(name);
      const row = rows.find((r) => r.name === name);
      if (row) {
        row.status = 'stopped';
        row.message = undefined;
      }
    },
    stopAll() {
      calls.stopAll++;
      for (const row of rows) {
        row.status = 'stopped';
        row.message = undefined;
      }
    },
    status(name): TunnelStatus {
      return rows.find((r) => r.name === name)?.status === 'running' ? 'running' : 'stopped';
    },
    states() {
      return rows.map((r) => ({ ...r }));
    },
    async autoStart() {
      calls.autoStart++;
      // 合同（core/tunnel autoStart）：只启 autoStart、运行中跳过、单个失败记 error 日志后继续
      for (const row of rows) {
        if (!row.autoStart || row.status === 'running') continue;
        try {
          await api.start(row.name);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          api.emit({ type: 'log', level: 'error', message: `隧道 "${row.name}" 启动失败: ${message}` });
        }
      }
    },
    onEvent(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  };
  return api;
}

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

beforeEach(() => {
  useLogs().clear();
});

// ---------- useTunnels（M2-T7：旧 useTunnels 行语义 + 事件日志 relay） ----------

describe('tui/useTunnels 隧道数据面', () => {
  it('初始行 = manager.states()（配置字段透传）', () => {
    const fake = fakeManager(makeRows());
    const { tunnels } = useTunnels({ load: configOf, manager: fake });

    expect(tunnels.value.map((t) => t.name)).toEqual(['web', 'db', 'ghost']);
    expect(tunnels.value[0]).toMatchObject({ localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, autoStart: true });
  });

  it('start 成功：manager.start 调用 + 行转 running；manager log 事件 relay 进 useLogs', async () => {
    const fake = fakeManager(makeRows());
    const { tunnels, start } = useTunnels({ load: configOf, manager: fake });

    fake.emit({ type: 'log', level: 'info', message: '正在连接 10.0.0.1...' });
    await start('db');

    expect(fake.calls.start).toEqual(['db']);
    expect(tunnels.value.find((t) => t.name === 'db')!.status).toBe('running');
    const logs = useLogs().logs.value;
    expect(logs.map((l) => [l.level, l.message])).toContainEqual(['info', '正在连接 10.0.0.1...']);
  });

  it('start 缺服务器：error 日志「找不到服务器」、不调 manager.start、行不变', async () => {
    const fake = fakeManager(makeRows());
    const { tunnels, start } = useTunnels({ load: configOf, manager: fake });

    await start('ghost');

    expect(fake.calls.start).toEqual([]);
    expect(tunnels.value.find((t) => t.name === 'ghost')!.status).toBe('stopped');
    expect(useLogs().logs.value.map((l) => l.message)).toContain('找不到服务器: missing');
  });

  it('start 未知名：静默 no-op（v0.1.0 等价）', async () => {
    const fake = fakeManager(makeRows());
    const { start } = useTunnels({ load: configOf, manager: fake });

    await start('nope');

    expect(fake.calls.start).toEqual([]);
    expect(useLogs().logs.value).toEqual([]);
  });

  it('R24 锚：会话内新增服务器/隧道后 start 重读配置可启动（操作时 loadConfig，不需重启 TUI；mock config 可变注入）', async () => {
    const fake = fakeManager(makeRows());
    // mock config 可变注入：load() 每次返回当前配置快照（模拟 loadConfig 读盘返回新对象——过期快照缺陷的触发条件）
    let cfg: AppConfig = { servers: [], tunnels: [], projects: [] };
    const { start } = useTunnels({ load: () => cfg, manager: fake });

    await start('web');
    expect(fake.calls.start).toEqual([]); // 会话开始时配置无 web → 静默 no-op（v0.1.0 等价）

    // 会话内 config.json 新增服务器+隧道（loadConfig 重读返回新快照）
    cfg = configOf();
    await start('web'); // 修复前：composable 创建时的一次性快照无 web → 静默 no-op，需重启 TUI

    expect(fake.calls.start).toEqual(['web']);
  });

  it('start 已运行：warn「已在运行」不重复启动（不误标 error 行——旧实现误标，意图行为修正）', async () => {
    const rows = makeRows();
    rows[0]!.status = 'running';
    const fake = fakeManager(rows);
    const { tunnels, start } = useTunnels({ load: configOf, manager: fake });

    await start('web');

    expect(fake.calls.start).toEqual([]);
    expect(tunnels.value.find((t) => t.name === 'web')!.status).toBe('running');
    expect(useLogs().logs.value.map((l) => [l.level, l.message])).toContainEqual(['warn', '隧道 "web" 已在运行']);
  });

  it('T7#3 starting 拦截：连接建立期重复按 s 不建双连接（warn「正在连接中」、manager.start 只一次）', async () => {
    const fake = fakeManager(makeRows());
    // 悬停「连接建立中」：manager.start 在 gate 放行前不落定（模拟 SSH 握手窗口——v0.1.0 继承竞态）
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const invoked: string[] = [];
    const origStart = fake.start.bind(fake);
    fake.start = async (name: string) => {
      invoked.push(name);
      await gate;
      await origStart(name);
    };
    const { tunnels, start } = useTunnels({ load: configOf, manager: fake });

    const first = start('db');
    const second = start('db'); // 握手窗口内重复按 s
    await new Promise((resolve) => setTimeout(resolve, 0)); // 排空微任务（不等在途连接落定）

    expect(invoked).toEqual(['db']); // manager.start 只发一次（不建双连接）
    expect(useLogs().logs.value.map((l) => [l.level, l.message])).toContainEqual(['warn', '隧道 "db" 正在连接中']);

    release();
    await Promise.all([first, second]);
    expect(fake.calls.start).toEqual(['db']);
    expect(tunnels.value.find((t) => t.name === 'db')!.status).toBe('running');
  });

  it('start 失败：error 日志「启动失败」+ 行转 error 带原因', async () => {
    const fake = fakeManager(makeRows(), { startErrors: { db: 'boom' } });
    const { tunnels, start } = useTunnels({ load: configOf, manager: fake });

    await start('db');

    const row = tunnels.value.find((t) => t.name === 'db')!;
    expect(row.status).toBe('error');
    expect(row.message).toBe('boom');
    expect(useLogs().logs.value.map((l) => l.message)).toContain('隧道 "db" 启动失败: boom');
  });

  it('stop：manager.stop + 行转 stopped + info「已停止」', async () => {
    const rows = makeRows();
    rows[0]!.status = 'running';
    const fake = fakeManager(rows);
    const { tunnels, stop } = useTunnels({ load: configOf, manager: fake });

    stop('web');

    expect(fake.calls.stop).toEqual(['web']);
    expect(tunnels.value.find((t) => t.name === 'web')!.status).toBe('stopped');
    expect(useLogs().logs.value.map((l) => [l.level, l.message])).toContainEqual(['info', '隧道 "web" 已停止']);
  });

  it('startAll：跳过运行中的，只启其余（缺服务器的记 error 日志不启动）', async () => {
    const rows = makeRows();
    rows[0]!.status = 'running';
    const fake = fakeManager(rows);
    const { startAll } = useTunnels({ load: configOf, manager: fake });

    await startAll();

    expect(fake.calls.start).toEqual(['db']); // web 运行中跳过；ghost 缺服务器不进 start
    expect(useLogs().logs.value.map((l) => l.message)).toContain('找不到服务器: missing');
  });

  it('autoStart：委托 manager.autoStart（只启 autoStart 隧道）+ 行刷新', async () => {
    const fake = fakeManager(makeRows());
    const { tunnels, autoStart } = useTunnels({ load: configOf, manager: fake });

    await autoStart();

    expect(fake.calls.autoStart).toBe(1);
    expect(fake.calls.start).toEqual(['web']); // 仅 autoStart=true
    expect(tunnels.value.find((t) => t.name === 'web')!.status).toBe('running');
    expect(tunnels.value.find((t) => t.name === 'db')!.status).toBe('stopped');
  });

  it('SSH 断开（stopped 事件）：行转 error 带原因（旧实现行残留 running，意图行为修正）', () => {
    const rows = makeRows();
    rows[0]!.status = 'running';
    const fake = fakeManager(rows);
    const { tunnels } = useTunnels({ load: configOf, manager: fake });

    // 模拟 core 合同：断开时 manager 先更新 states 再发 stopped 事件
    rows[0]!.status = 'error';
    rows[0]!.message = 'SSH 连接断开';
    fake.emit({ type: 'stopped', name: 'web', reason: 'disconnect' });

    const row = tunnels.value.find((t) => t.name === 'web')!;
    expect(row.status).toBe('error');
    expect(row.message).toBe('SSH 连接断开');
  });

  it('cleanup：stopAll 收尾（q 干净退出的隧道清理）', () => {
    const fake = fakeManager(makeRows());
    const { cleanup } = useTunnels({ load: configOf, manager: fake });

    cleanup();
    expect(fake.calls.stopAll).toBe(1);
  });

  it('R25 锚：refresh() 重读 states——会话内新增隧道即刻可见（不需重启 TUI）', () => {
    // 可变配置（模拟会话内编辑 config.json 新增隧道）+ 真 manager（states 操作时重读 R24）
    const cfg: AppConfig = {
      servers: [{ name: 'srv', host: '10.0.0.1', port: 22, username: 'root', password: 'pw' }],
      tunnels: [],
      projects: [],
    };
    const { tunnels, refresh } = useTunnels({ load: () => cfg, manager: createTunnelManager(() => cfg) });
    expect(tunnels.value).toEqual([]);

    // 会话内新增隧道（config.json 被外部改写等价）
    cfg.tunnels.push({
      name: 'deploy-cli-test-new',
      server: 'srv',
      localPort: 18080,
      remoteHost: '127.0.0.1',
      remotePort: 80,
      autoStart: false,
    });
    refresh();

    expect(tunnels.value.map((t) => t.name)).toEqual(['deploy-cli-test-new']);
  });
});

// ---------- TunnelsPanel（面板 5：旧 TunnelPanel j/k/s/x/a 语义迁移） ----------

describe('tui/TunnelsPanel', () => {
  const ROWS: TunnelState[] = [
    { name: 'web', server: 'srv', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, autoStart: true, status: 'running' },
    { name: 'db', server: 'srv', localPort: 3307, remoteHost: 'db.internal', remotePort: 3306, autoStart: false, status: 'stopped' },
    { name: 'bad', server: 'srv', localPort: 9999, remoteHost: '127.0.0.1', remotePort: 1, autoStart: false, status: 'error', message: 'SSH 连接断开' },
  ];

  it('渲染字段：状态符号（●/○/✗）、名称、端口映射、(auto)、错误原因', async () => {
    const { frame } = await mountWithProps(TunnelsPanel, { rows: ROWS });
    const out = frame();

    expect(out).toContain('5. Tunnels 隧道');
    expect(out).toContain('●'); // running
    expect(out).toContain('○'); // stopped
    expect(out).toContain('✗'); // error
    expect(out).toContain('web');
    expect(out).toContain(':8080 -> 127.0.0.1:80');
    expect(out).toContain('(auto)');
    expect(out).toContain('db');
    expect(out).toContain(':3307 -> db.internal:3306');
    expect(out).toContain('bad');
    expect(out).toContain('SSH 连接断开'); // 错误原因行内可见
  });

  it('空列表显示（暂无隧道配置 + 配置指引）', async () => {
    const { frame } = await mountWithProps(TunnelsPanel, { rows: [] });
    expect(frame()).toContain('暂无隧道配置');
    expect(frame()).toContain('~/.deploy-cli/config.json');
  });

  it('动作事件出口（旧 TunnelPanel 语义 + R21 确认闸）：j/k 移动，s/a 直执行，x 经确认才发 stop', async () => {
    const started: string[] = [];
    const stopped: string[] = [];
    let startAll = 0;
    const { write } = await mountWithProps(TunnelsPanel, {
      rows: ROWS,
      onStart: (name: string) => started.push(name),
      onStop: (name: string) => stopped.push(name),
      onStartAll: () => startAll++,
    });

    await write('s'); // 选中第 1 行（web）；start 类直接执行（R21）
    await write('j');
    await write('s'); // 第 2 行（db）
    await write('x'); // 第 2 行（db）→ 确认弹窗
    await write('y');
    await write('j');
    await write('x'); // 第 3 行（bad）→ 确认弹窗
    await write('y');
    await write('a');

    expect(started).toEqual(['web', 'db']);
    expect(stopped).toEqual(['db', 'bad']);
    expect(startAll).toBe(1);
  });

  it('R21 锚：x 停止走 ConfirmModal——n/Esc 取消不发 stop、弹窗期 j 不漂移；s/a 无确认直执行', async () => {
    const started: string[] = [];
    const stopped: string[] = [];
    let startAll = 0;
    const { write, frame } = await mountWithProps(TunnelsPanel, {
      rows: ROWS,
      onStart: (name: string) => started.push(name),
      onStop: (name: string) => stopped.push(name),
      onStartAll: () => startAll++,
    });

    await write('x'); // 弹确认（选中第 1 行 web）
    expect(frame()).toContain('确认停止隧道 web');
    expect(frame()).toContain('将中断在用连接');
    await write('j'); // 弹窗期 j 不改选中
    await write('n'); // 取消
    expect(stopped).toEqual([]);

    await write('x'); // 重开确认：目标仍是 web（未漂移）
    expect(frame()).toContain('确认停止隧道 web');
    await write('y');
    expect(stopped).toEqual(['web']);

    await write('s'); // start 类无确认直执行
    expect(started).toEqual(['web']);
    await write('a');
    expect(startAll).toBe(1);
  });

  it('j/k 到边界不越界；↑/↓ 同义', async () => {
    const started: string[] = [];
    const { write } = await mountWithProps(TunnelsPanel, {
      rows: ROWS,
      onStart: (name: string) => started.push(name),
    });

    await write('k'); // 顶不上移
    await write('s');
    await write('j');
    await write('j');
    await write('j'); // 超出尾行停在最后
    await write('s');
    await write('down'); // ↑/↓ 同义
    await write('s');

    expect(started).toEqual(['web', 'bad', 'bad']);
  });
});
