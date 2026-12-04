import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { h, type Component } from 'vue';
import { createApp } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
import ScriptsPanel from '../../src/tui/components/ScriptsPanel.vue';
import { useScripts } from '../../src/tui/composables/useScripts';
import { useLogs } from '../../src/tui/composables/useLogs';
import type { AppConfig, DeployScript } from '../../src/types';

// ---------- 公共测试夹具：临时项目 + deploy/ 脚本（真实 bash 执行，资源前缀 deploy-cli-test-） ----------

const tmpDirs: string[] = [];

function tmpProjectWith(scripts: Record<string, string>): { name: string; path: string; deployDir: string } {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  tmpDirs.push(dir);
  mkdirSync(resolve(dir, 'deploy'), { recursive: true });
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(resolve(dir, 'deploy', name), `#!/usr/bin/env bash\n${body}\n`, 'utf-8');
  }
  return { name: 'proj', path: dir, deployDir: 'deploy' };
}

function configWith(...projects: { name: string; path: string; deployDir: string }[]): AppConfig {
  return { servers: [], tunnels: [], projects };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
  useLogs().clear();
});

beforeEach(() => {
  useLogs().clear();
});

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

// ---------- useScripts（M2-T7：v0.1.0 deploy-runner 并入的数据面） ----------

describe('tui/useScripts 脚本扫描/执行（v0.1.0 useDeploy 等价迁移）', () => {
  it('scan：*.sh 按名排序进 rows、非脚本忽略；日志「扫描完成」计数', () => {
    const project = tmpProjectWith({ 'b.sh': 'echo b', 'a.sh': 'echo a', 'note.txt': 'x' });
    const { rows, scan } = useScripts({ load: () => configWith(project) });

    scan();

    expect(rows.value.map((s) => s.name)).toEqual(['a.sh', 'b.sh']);
    expect(rows.value[0]).toMatchObject({ project: 'proj', path: resolve(project.path, 'deploy', 'a.sh') });
    expect(useLogs().logs.value.map((l) => l.message)).toContain('扫描完成: 1 个项目, 2 个脚本');
  });

  it('run 成功：输出行进日志（缩进行）、✓ 完成、lastResult=success、running 清空', async () => {
    const project = tmpProjectWith({ 'hello.sh': 'echo hello' });
    const { rows, running, scan, run } = useScripts({ load: () => configWith(project) });
    scan();

    await run(rows.value[0]!);

    const messages = useLogs().logs.value.map((l) => [l.level, l.message]);
    expect(messages).toContainEqual(['info', '▸ proj/hello.sh']);
    expect(messages).toContainEqual(['info', '  hello']);
    expect(messages).toContainEqual(['success', '✓ proj/hello.sh 完成']);
    expect(rows.value[0]!.lastResult).toBe('success');
    expect(rows.value[0]!.lastRun).toBeDefined();
    expect(running.value).toBeNull();
  });

  it('run 失败：✗ 失败 (exit N)、lastResult=fail、running 清空', async () => {
    const project = tmpProjectWith({ 'boom.sh': 'exit 3' });
    const { rows, running, scan, run } = useScripts({ load: () => configWith(project) });
    scan();

    await run(rows.value[0]!);

    const messages = useLogs().logs.value.map((l) => [l.level, l.message]);
    expect(messages).toContainEqual(['error', '✗ proj/boom.sh 失败 (exit 3)']);
    expect(rows.value[0]!.lastResult).toBe('fail');
    expect(running.value).toBeNull();
  });

  it('run 传参（旧 p 语义）：args 透传脚本、开始日志带参数', async () => {
    const project = tmpProjectWith({ 'args.sh': 'echo "$@"' });
    const { rows, scan, run } = useScripts({ load: () => configWith(project) });
    scan();

    await run(rows.value[0]!, ['x', 'y']);

    const messages = useLogs().logs.value.map((l) => l.message);
    expect(messages).toContain('▸ proj/args.sh x y');
    expect(messages).toContain('  x y');
    expect(messages).toContain('✓ proj/args.sh 完成');
  });

  it('运行中拒绝二次执行：warn「已有脚本在运行」（v0.1.0 等价）', async () => {
    const project = tmpProjectWith({ 'slow.sh': 'sleep 0.2; echo done' });
    const { rows, running, scan, run } = useScripts({ load: () => configWith(project) });
    scan();

    const first = run(rows.value[0]!);
    await run(rows.value[0]!, ['again']); // 快速二次：应被拒

    expect(running.value).toBe('proj/slow.sh');
    expect(useLogs().logs.value.map((l) => l.message)).toContain('已有脚本在运行: proj/slow.sh');
    await first;
    expect(running.value).toBeNull();
  });

  it('项目无 deploy/ 目录：scan 出空表不抛', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    tmpDirs.push(dir);
    const { rows, scan } = useScripts({
      load: () => configWith({ name: 'bare', path: dir, deployDir: 'deploy' }),
    });

    scan();
    expect(rows.value).toEqual([]);
  });
});

// ---------- ScriptsPanel（旧 DeployPanel j/k/Enter/p 语义迁移） ----------

describe('tui/ScriptsPanel', () => {
  const ROWS: DeployScript[] = [
    { project: 'proj-a', name: 'deploy.sh', path: '/srv/proj-a/deploy/deploy.sh', lastResult: 'success' },
    { project: 'proj-b', name: 'docs.sh', path: '/srv/proj-b/deploy/docs.sh', lastResult: 'fail' },
    { project: 'proj-c', name: 'clean.sh', path: '/srv/proj-c/deploy/clean.sh' },
  ];

  it('渲染字段：project/name、结果标记（✓/✗）、running 指示', async () => {
    const { frame } = await mountWithProps(ScriptsPanel, { rows: ROWS, running: 'proj-c/clean.sh' });
    const out = frame();

    expect(out).toContain('proj-a/deploy.sh');
    expect(out).toContain('proj-b/docs.sh');
    expect(out).toContain('proj-c/clean.sh');
    expect(out).toContain('✓');
    expect(out).toContain('✗');
    expect(out).toContain('running...');
  });

  it('空列表显示（暂无部署脚本）', async () => {
    const { frame } = await mountWithProps(ScriptsPanel, { rows: [], running: null });
    expect(frame()).toContain('暂无部署脚本');
  });

  it('动作事件出口（旧 DeployPanel 语义）：j/k 移动选中、Enter 发 run 空参、f 发 refresh', async () => {
    const runs: [string, string[]][] = [];
    let refreshed = 0;
    const { write } = await mountWithProps(ScriptsPanel, {
      rows: ROWS,
      running: null,
      onRun: (script: DeployScript, args: string[]) => runs.push([script.name, args]),
      onRefresh: () => refreshed++,
    });

    await write('\r'); // enter → 选中第 1 行
    await write('j');
    await write('\r'); // 第 2 行
    await write('f');

    expect(runs).toEqual([
      ['deploy.sh', []],
      ['docs.sh', []],
    ]);
    expect(refreshed).toBe(1);
  });

  it('p 传参执行（旧 InputModal 语义）：开参数弹窗、输入参数、Enter 发 run 带参', async () => {
    const runs: [string, string[]][] = [];
    const { write, frame } = await mountWithProps(ScriptsPanel, {
      rows: ROWS,
      running: null,
      onRun: (script: DeployScript, args: string[]) => runs.push([script.name, args]),
    });

    await write('p');
    expect(frame()).toContain('执行: proj-a/deploy.sh');
    expect(frame()).toContain('[Enter] 执行 [Esc] 取消');

    await write('a');
    await write(' ');
    await write('b');
    await write('\r');

    expect(runs).toEqual([['deploy.sh', ['a', 'b']]]);
    expect(frame()).not.toContain('执行: proj-a/deploy.sh'); // 弹窗已关
  });

  it('p 弹窗 Esc 取消不执行；弹窗期间 j/k/Enter 不触达列表', async () => {
    const runs: [string, string[]][] = [];
    const { write, frame } = await mountWithProps(ScriptsPanel, {
      rows: ROWS,
      running: null,
      onRun: (script: DeployScript, args: string[]) => runs.push([script.name, args]),
    });

    await write('j'); // 选中第 2 行
    await write('p');
    await write('j'); // 弹窗期间：不应改选中
    await write('\x1b'); // esc 取消

    expect(runs).toEqual([]);
    expect(frame()).not.toContain('执行:');

    await write('\r'); // 取消后 Enter 作用于仍是第 2 行
    expect(runs).toEqual([['docs.sh', []]]);
  });
});
