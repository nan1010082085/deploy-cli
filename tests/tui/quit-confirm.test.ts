import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createApp } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';

// ---- Rec 4：q 退出在途任务走 ConfirmModal 确认（deploy/脚本在途时提示） ----
// core/deploy 受控挂起（runDeploy/runDeployScript 永不落定 → 在途态常驻），其余面走真实现/轻 mock
const mockDeploy = vi.hoisted(() => ({
  runDeploy: null as null | ((...args: unknown[]) => Promise<unknown>),
  runDeployScript: null as null | ((...args: unknown[]) => void),
}));
vi.mock('../../src/core/deploy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/deploy')>();
  return {
    ...actual,
    runDeploy: (...args: unknown[]) =>
      mockDeploy.runDeploy ? mockDeploy.runDeploy(...args) : actual.runDeploy(args[0] as never, args[1] as never),
    runDeployScript: (...args: unknown[]) =>
      mockDeploy.runDeployScript ? mockDeploy.runDeployScript(...args) : actual.runDeployScript(...(args as never[])),
  };
});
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

/** 挂起的 runDeploy：记录调用后永不让步（deploy 在途态常驻） */
function hangRunDeploy(): void {
  mockDeploy.runDeploy = () => new Promise(() => {});
}

/** 挂起的 runDeployScript：不回调 onDone（脚本在途态常驻） */
function hangRunDeployScript(): void {
  mockDeploy.runDeployScript = () => {};
}

describe('tui App q 退出在途任务确认（Rec 4）', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    writeFileSync(resolve(dir, 'deploy.yaml'), 'name: deploy-cli-test\ntype: image\nimage: nginx:alpine\n', 'utf-8');
    mockConfig.current.projects = [{ name: 'deploy-cli-test', path: dir, deployDir: 'deploy' }];
    mockDeploy.runDeploy = null;
    mockDeploy.runDeployScript = null;
  });

  afterEach(() => {
    mockConfig.current.projects = [];
    rmSync(dir, { recursive: true, force: true });
  });

  function mount() {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let frame = '';
    const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
    const app = createApp(App);
    let exited = false;
    void app.waitUntilExit().then(() => (exited = true));
    bridge.mount(app, { stdin, stdout, color: false });
    return {
      write: (data: string) => bridge.writeInput(data),
      frame: () => frame,
      exited: () => exited,
      wait: (ms = 80) => new Promise((r) => setTimeout(r, ms)),
    };
  }

  it('deploy 在途按 q 不直接退出：弹确认（任务名可见），n 取消续跑、y 确认才退出', async () => {
    hangRunDeploy();
    const h = mount();
    await h.wait();
    expect(h.frame()).toContain('1. Projects 项目');

    await h.write('d'); // 启动部署（runDeploy 挂起 → 在途）
    await h.wait();
    expect(h.frame()).toContain('3. Deploy 部署');

    await h.write('q'); // 在途 → 确认弹窗而非退出
    await h.wait();
    expect(h.exited()).toBe(false);
    expect(h.frame()).toContain('退出将中断');
    expect(h.frame()).toContain('deploy-cli-test'); // 目标全名（安全核对内容）
    expect(h.frame()).toContain('[y] 确认');

    await h.write('n'); // 取消：弹窗关、任务续跑
    await h.wait();
    expect(h.exited()).toBe(false);
    expect(h.frame()).not.toContain('退出将中断');

    await h.write('q'); // 再次退出 → y 才退出
    await h.wait();
    await h.write('y');
    await h.wait(150);
    expect(h.exited()).toBe(true);
  });

  it('脚本在途（浮层已关）按 q 同样弹确认；无在途 q 直接退出不弹', async () => {
    mkdirSync(resolve(dir, 'deploy'));
    writeFileSync(resolve(dir, 'deploy', 'hello.sh'), 'echo hi\n', 'utf-8');
    hangRunDeployScript();
    const h = mount();
    await h.wait();

    await h.write('r'); // 开脚本浮层
    await h.wait();
    expect(h.frame()).toContain('Scripts 脚本');
    await h.write('\r'); // Enter → R21 确认
    await h.wait();
    await h.write('y'); // 确认执行（挂起 → 在途）
    await h.wait();
    await h.write('\x1b'); // Esc 关浮层（任务仍在途）
    await h.wait();
    expect(h.frame()).toContain('1. Projects 项目');

    await h.write('q');
    await h.wait();
    expect(h.exited()).toBe(false);
    expect(h.frame()).toContain('退出将中断');
    expect(h.frame()).toContain('hello.sh');

    await h.write('y');
    await h.wait(150);
    expect(h.exited()).toBe(true);
  });

  it('无在途任务：q 直接干净退出（不弹确认）', async () => {
    const h = mount();
    await h.wait();
    await h.write('q');
    await h.wait(150);
    expect(h.exited()).toBe(true);
    expect(h.frame()).not.toContain('退出将中断');
  });
});
