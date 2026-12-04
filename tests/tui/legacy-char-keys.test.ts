import { describe, it, expect, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { createApp, type Component } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
import { PassThrough } from 'node:stream';
import TunnelPanel from '../../src/components/TunnelPanel.vue';
import DeployPanel from '../../src/components/DeployPanel.vue';
import InputModal from '../../src/components/InputModal.vue';
import type { TunnelState, DeployScript } from '../../src/types';

// ---- App 依赖隔离：loadConfig/隧道/脚本全 mock，杜绝真实 config 读取与 SSH spawn ----
vi.mock('../../src/lib/config', () => ({
  loadConfig: () => ({ servers: [], tunnels: [], projects: [] }),
  saveConfig: () => {},
}));
vi.mock('../../src/lib/tunnel', () => ({
  startTunnel: async () => {},
  stopTunnel: async () => {},
  stopAllTunnels: async () => {},
  buildTunnelStates: () => [],
}));
vi.mock('../../src/lib/deploy-runner', () => ({
  discoverScripts: () => [],
  runDeployScript: async () => {},
  saveScriptResult: () => {},
}));
import App from '../../src/App.vue';

/** 以包装根组件带 props 挂载，返回 bridge + 最近一帧 */
async function mountWithProps(root: Component, props: Record<string, unknown>) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let frame = '';
  const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
  const app = createApp({ setup: () => () => h(root, props) });
  bridge.mount(app, { stdin, stdout, color: false });
  await app.waitUntilRenderFlush();
  await nextTick();
  return {
    app,
    write: (data: string) => bridge.writeInput(data),
    frame: () => frame,
  };
}

const TUNNELS: TunnelState[] = [
  { name: 'deploy-cli-test-t1', server: 's', localPort: 1, remoteHost: 'h', remotePort: 2, autoStart: false, status: 'stopped' },
  { name: 'deploy-cli-test-t2', server: 's', localPort: 3, remoteHost: 'h', remotePort: 4, autoStart: false, status: 'stopped' },
];

const SCRIPT: DeployScript = { project: 'deploy-cli-test', name: 'deploy.sh', path: '/tmp/deploy-cli-test/deploy.sh' };

describe('旧 TUI 字符快捷键回归（R16 热修：@vue-tui 0.3.0 text 事件适配）', () => {
  it('TunnelPanel：j/k 移动选中 + s/x/a 字符键驱动 start/stop/startAll', async () => {
    const started: string[] = [];
    const stopped: string[] = [];
    let startAll = 0;
    const { write } = await mountWithProps(TunnelPanel, {
      tunnels: TUNNELS,
      isActive: true,
      onStart: (n: string) => started.push(n),
      onStop: (n: string) => stopped.push(n),
      onStartAll: () => startAll++,
    });

    await write('s'); // 选中第 1 条 → start
    await write('j'); // 下移
    await write('x'); // 选中第 2 条 → stop
    await write('a'); // startAll

    expect(started).toEqual(['deploy-cli-test-t1']);
    expect(stopped).toEqual(['deploy-cli-test-t2']);
    expect(startAll).toBe(1);
  });

  it('DeployPanel：p 字符键驱动 runWithParams（enter 命名键不受影响）', async () => {
    const withParams: DeployScript[] = [];
    const run: DeployScript[] = [];
    const { write } = await mountWithProps(DeployPanel, {
      scripts: [SCRIPT],
      isActive: true,
      running: null,
      onRun: (s: DeployScript) => run.push(s),
      onRunWithParams: (s: DeployScript) => withParams.push(s),
    });

    await write('p');
    expect(withParams).toEqual([SCRIPT]);
    expect(run).toEqual([]);

    await write('\r'); // enter（命名键路径）
    expect(run).toEqual([SCRIPT]);
  });

  it('InputModal：字符键落输入框、backspace 删、enter 提交', async () => {
    let submitted: Record<string, string> | null = null;
    // visible 需 false→true 触发字段初始化（watch 无 immediate）
    const props = reactive<Record<string, unknown>>({
      visible: false,
      title: '测试',
      fields: [{ key: 'name', label: '名称', default: '' }],
      onSubmit: (v: Record<string, string>) => (submitted = v),
      onCancel: () => {},
    });
    const { write } = await mountWithProps(InputModal, props);
    props.visible = true;
    await nextTick();

    await write('h');
    await write('i');
    await write('\x7f'); // backspace（DEL）→ "h"
    await write('!');
    await write('\r'); // enter 提交

    expect(submitted).toEqual({ name: 'h!' });
  });
});

describe('旧 TUI App 字符快捷键回归（R16 热修）', () => {
  it('2 切面板（focus 反映）+ q 退出干净 resolve', async () => {
    const { app, write, frame } = await mountWithProps(App, {});

    expect(frame()).toContain('focus: tunnels');
    await write('2');
    expect(frame()).toContain('focus: deploy');
    await write('3');
    expect(frame()).toContain('focus: output');

    await write('q');
    await app.waitUntilExit(); // q → cleanup+exit（无 error 则 resolve）
  });
});
