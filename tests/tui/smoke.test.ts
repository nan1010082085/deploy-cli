import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createApp, renderToString, type TuiInputEvent } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
// ---- Task 5 起 App 装配 useProjects/useContainers：core 依赖全 mock，杜绝真实 config 读取与 docker spawn ----
const mockDocker = vi.hoisted(() => ({
  removeCalls: [] as [string, { force?: boolean } | undefined][],
}));
// T7 R20 起 config mock 可变（脚本浮层锚需要带项目的注册表；用例自行复位）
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
  // T6 起 App 装配 useDeployRun（expandPath 归一项目路径），mock 面补出防真实解析
  expandPath: (p: string) => p,
}));
vi.mock('../../src/core/docker', () => ({
  createDocker: () => ({
    // 一行容器：确认弹窗全局键停用用例需要可选中目标
    listContainers: async () => [
      { id: 'c1', name: 'deploy-cli-test-m1', image: 'nginx:alpine', state: 'running', status: 'Up 1 minute', ports: '' },
    ],
    logs: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeUp: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeDown: async () => ({ code: 0, stdout: '', stderr: '' }),
    composeBuild: async () => ({ code: 0, stdout: '', stderr: '' }),
    restart: async () => ({ code: 0, stdout: '', stderr: '' }),
    stop: async () => ({ code: 0, stdout: '', stderr: '' }),
    remove: async (name: string, o?: { force?: boolean }) => {
      mockDocker.removeCalls.push([name, o]);
      return { code: 0, stdout: '', stderr: '' };
    },
  }),
}));
import App from '../../src/tui/App.vue';
import { useLogs } from '../../src/tui/composables/useLogs';
import { dispatchKey, PANEL_IDS } from '../../src/tui/composables/useKeymap';

/** 构造 key 事件（TuiKeyModifiers 全字段） */
function keyEvent(characterOrName: { character: string } | { name: string }): TuiInputEvent {
  const mods = { shift: false, alt: false, ctrl: false, meta: false, super: false, hyper: false };
  return { type: 'key', key: { ...mods, ...characterOrName } } as TuiInputEvent;
}

describe('tui/useLogs 全局日志 store（Task 2 #3 sink 归宿）', () => {
  beforeEach(() => {
    useLogs().clear();
  });

  it('pushLine 按 stream 分级：stderr→error 级、stdout→info 级', () => {
    const { pushLine, logs } = useLogs();
    pushLine('正常输出行', 'stdout');
    pushLine('错误输出行', 'stderr');
    pushLine('缺省当 stdout');

    expect(logs.value.map((l) => [l.level, l.message])).toEqual([
      ['info', '正常输出行'],
      ['error', '错误输出行'],
      ['info', '缺省当 stdout'],
    ]);
  });

  it('log/info/success/warn/error 落对应级别；time 为 HH:mm:ss；useLogs() 全局同实例', () => {
    const a = useLogs();
    const b = useLogs();
    a.info('i');
    a.success('s');
    a.warn('w');
    a.error('e');

    expect(b.logs.value.map((l) => l.level)).toEqual(['info', 'success', 'warn', 'error']);
    for (const entry of b.logs.value) {
      expect(entry.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    }
    b.clear();
    expect(a.logs.value).toEqual([]);
  });
});

describe('tui/useKeymap 键位路由', () => {
  it('1-6 按 PANEL_IDS 顺序切面板', () => {
    for (let i = 0; i < PANEL_IDS.length; i++) {
      expect(dispatchKey({ type: 'text', text: String(i + 1) })).toEqual({ kind: 'panel', panel: PANEL_IDS[i] });
    }
  });

  it('q→quit、?→help', () => {
    expect(dispatchKey({ type: 'text', text: 'q' })).toEqual({ kind: 'quit' });
    expect(dispatchKey({ type: 'text', text: '?' })).toEqual({ kind: 'help' });
  });

  it('无关字符/多字符文本/命名键（enter/escape/up）→ null 不分发', () => {
    expect(dispatchKey({ type: 'text', text: 'x' })).toBeNull();
    expect(dispatchKey({ type: 'text', text: '12' })).toBeNull();
    expect(dispatchKey(keyEvent({ name: 'enter' }))).toBeNull();
    expect(dispatchKey(keyEvent({ name: 'escape' }))).toBeNull();
    expect(dispatchKey(keyEvent({ name: 'up' }))).toBeNull();
    expect(dispatchKey({ type: 'paste', text: 'q' })).toBeNull();
  });

  it('key 事件形状（character/name）同样可路由', () => {
    expect(dispatchKey(keyEvent({ character: '3' }))).toEqual({ kind: 'panel', panel: PANEL_IDS[2] });
    expect(dispatchKey(keyEvent({ character: 'q' }))).toEqual({ kind: 'quit' });
    expect(dispatchKey(keyEvent({ name: '2' }))).toEqual({ kind: 'panel', panel: PANEL_IDS[1] });
  });
});

describe('tui App 渲染冒烟（renderToString）', () => {
  it('输出含面板实装/骨架：标题/Projects 实装字段/footer 键位提示', () => {
    const out = renderToString(App, { width: 120 });
    expect(out).toContain('Deploy CLI');
    // 默认面板=Projects（Task 5 实装：项目列表字段）
    expect(out).toContain('1. Projects 项目');
    expect(out).toContain('NAME');
    expect(out).toContain('（暂无项目）');
    // footer 键位提示
    expect(out).toContain('1-6 切换面板');
    expect(out).toContain('q 退出');
  });
});

describe('tui App 键位交互冒烟（test host bridge）', () => {
  it('2 切 Containers（实装）/3 切 Deploy（T6 实装空态）、? 开关帮助、q 干净退出', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let frame = '';
    const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
    const app = createApp(App);
    bridge.mount(app, { stdin, stdout, color: false });
    await app.waitUntilRenderFlush();
    expect(frame).toContain('1. Projects 项目');

    await bridge.writeInput('2');
    expect(frame).toContain('2. Containers 容器');
    expect(frame).not.toContain('1. Projects 项目');

    // 3 Deploy：T6 实装（步骤条面板，无部署任务时为空态）
    await bridge.writeInput('3');
    expect(frame).toContain('3. Deploy 部署');
    expect(frame).toContain('暂无部署任务');

    await bridge.writeInput('?');
    expect(frame).toContain('快捷键帮助');
    await bridge.writeInput('?');
    expect(frame).not.toContain('快捷键帮助');

    await bridge.writeInput('q');
    await app.waitUntilExit(); // exit() 无 error → resolve；带 error 会 reject 令本用例失败
  });

  it('R20 锚：Projects r 开脚本浮层（扫描该项目 deploy/、浮层挂模态闸 q 不退出）→ Esc 关闭回 Projects', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    mkdirSync(resolve(dir, 'deploy'));
    writeFileSync(resolve(dir, 'deploy', 'hello.sh'), 'echo hi\n', 'utf-8');
    mockConfig.current.projects = [{ name: 'deploy-cli-test', path: dir, deployDir: 'deploy' }];
    try {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      let frame = '';
      const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
      const app = createApp(App);
      let exited = false;
      void app.waitUntilExit().then(() => (exited = true));
      bridge.mount(app, { stdin, stdout, color: false });
      await app.waitUntilRenderFlush();
      expect(frame).toContain('1. Projects 项目'); // 项目已注册（80 列下行名截断，行存在即可）

      await bridge.writeInput('r'); // 项目动作：开脚本浮层
      await app.waitUntilRenderFlush();
      expect(frame).toContain('Scripts 脚本');
      expect(frame).toContain('deploy-cli-test/hello.sh'); // 扫描该项目 deploy/ 列表可见

      await bridge.writeInput('q'); // 浮层模态闸：不退出（删 useModalGate 此处必红）
      await new Promise((r) => setTimeout(r, 100));
      expect(exited).toBe(false);

      await bridge.writeInput('\x1b'); // esc 关闭浮层
      expect(frame).toContain('1. Projects 项目');

      await bridge.writeInput('q');
      await app.waitUntilExit();
      expect(exited).toBe(true);
    } finally {
      mockConfig.current.projects = [];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('确认弹窗期间全局键停用（R17）：3 不切面板、q 不退出；取消后恢复', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let frame = '';
    const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
    const app = createApp(App);
    let exited = false;
    void app.waitUntilExit().then(() => (exited = true));
    bridge.mount(app, { stdin, stdout, color: false });
    await app.waitUntilRenderFlush();

    await bridge.writeInput('2'); // Containers
    await app.waitUntilRenderFlush();
    expect(frame).toContain('deploy-cli-test-m1'); // 行已加载
    await bridge.writeInput('x'); // 弹确认删除
    expect(frame).toContain('将停止并强制删除容器 deploy-cli-test-m1？');

    await bridge.writeInput('3'); // 全局键停用：不切 Deploy
    expect(frame).toContain('将停止并强制删除容器 deploy-cli-test-m1？');
    expect(frame).not.toContain('3. Deploy 部署');

    await bridge.writeInput('q'); // 全局键停用：不退出
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(exited).toBe(false);

    await bridge.writeInput('n'); // 取消 → 弹窗关
    expect(frame).not.toContain('将停止并强制删除');

    await bridge.writeInput('3'); // 恢复：可切面板
    expect(frame).toContain('3. Deploy 部署');

    await bridge.writeInput('q');
    await app.waitUntilExit();
  });

  it('R19 锚：n 开向导后全局键停用（q 不退出、3 不切面板）；esc 关闭后恢复', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let frame = '';
    const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
    const app = createApp(App);
    let exited = false;
    void app.waitUntilExit().then(() => (exited = true));
    bridge.mount(app, { stdin, stdout, color: false });
    await app.waitUntilRenderFlush();

    await bridge.writeInput('n'); // 创建向导
    await app.waitUntilRenderFlush();
    expect(frame).toContain('第 1 步');
    expect(frame).toContain('创建向导');

    await bridge.writeInput('q'); // 模态闸：不退出（删 useModalGate 此处必红）
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(exited).toBe(false);
    expect(frame).toContain('创建向导');

    await bridge.writeInput('3'); // 模态闸：不切 Deploy
    expect(frame).toContain('创建向导');
    expect(frame).not.toContain('3. Deploy 部署');

    await bridge.writeInput('\x1b'); // esc 关闭向导
    expect(frame).toContain('1. Projects 项目');

    await bridge.writeInput('3'); // 恢复：可切面板
    expect(frame).toContain('3. Deploy 部署');

    await bridge.writeInput('q');
    await app.waitUntilExit();
    expect(exited).toBe(true);
  });

  it('R18：x 确认后 remove 带 force:true 透传 DockerApi（运行中容器删除）', async () => {
    mockDocker.removeCalls.length = 0;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let frame = '';
    const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
    const app = createApp(App);
    bridge.mount(app, { stdin, stdout, color: false });
    await app.waitUntilRenderFlush();

    await bridge.writeInput('2'); // Containers（mock 行为 running 态）
    await app.waitUntilRenderFlush();
    await bridge.writeInput('x');
    expect(frame).toContain('将停止并强制删除容器 deploy-cli-test-m1？'); // 文案与强制语义一致
    await bridge.writeInput('y');
    await new Promise((resolve) => setTimeout(resolve, 100)); // 等动作链（remove→刷新）落定

    expect(mockDocker.removeCalls).toEqual([['deploy-cli-test-m1', { force: true }]]);

    await bridge.writeInput('q');
    await app.waitUntilExit();
  });

  it('R25 锚：会话内新增隧道→切到 Tunnels 面板即可见（面板切换刷新，不需重启 TUI）', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let frame = '';
    const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
    const app = createApp(App);
    let exited = false;
    void app.waitUntilExit().then(() => (exited = true));
    bridge.mount(app, { stdin, stdout, color: false });
    await app.waitUntilRenderFlush();

    // 会话内新增隧道（等价 config.json 被外部改写）——创建前 config 无任何隧道
    mockConfig.current.tunnels = [
      {
        name: 'deploy-cli-test-new',
        server: 'srv',
        localPort: 18080,
        remoteHost: '127.0.0.1',
        remotePort: 80,
        autoStart: false,
      },
    ] as never;
    try {
      await bridge.writeInput('5'); // 切 Tunnels 面板 → 刷新即见
      await app.waitUntilRenderFlush();
      expect(frame).toContain('deploy-cli-test-new');
      expect(frame).toContain('18080'); // 端口映射同渲染
    } finally {
      mockConfig.current.tunnels = [];
    }

    await bridge.writeInput('q');
    await app.waitUntilExit();
    expect(exited).toBe(true);
  });
});
