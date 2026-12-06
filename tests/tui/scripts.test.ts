import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { h, type Component } from 'vue';
import { Box, createApp } from '@vue-tui/runtime';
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

/** 以包装根组件带 props 挂载（口径同 tests/tui/panels.test.ts；R23：定尺寸父容器模拟面板主区——absolute 弹窗锚定父内容盒） */
async function mountWithProps(root: Component, props: Record<string, unknown>, color: boolean | 'truecolor' = false) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let frame = '';
  const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
  const app = createApp({ setup: () => () => h(Box, { width: 80, height: 20, flexDirection: 'column' }, () => [h(root, props)]) });
  bridge.mount(app, { stdin, stdout, color });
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

  it('scan(name) 按项目扫描（R20 浮层=项目动作，只扫选中项目 deploy/）', () => {
    const projA = tmpProjectWith({ 'a.sh': 'echo a' });
    const projB = tmpProjectWith({ 'b.sh': 'echo b', 'c.sh': 'echo c' });
    const { rows, scan } = useScripts({ load: () => configWith(projA, { ...projB, name: 'proj-b' }) });

    scan('proj-b');

    expect(rows.value.map((s) => `${s.project}/${s.name}`)).toEqual(['proj-b/b.sh', 'proj-b/c.sh']);
    expect(useLogs().logs.value.map((l) => l.message)).toContain('扫描完成: 1 个项目, 2 个脚本');
  });

  it('R24 锚：会话内新建项目后 scan(name) 即刻可见（操作时重读 config，不需重启 TUI；mock config 可变注入）', () => {
    const projA = tmpProjectWith({ 'a.sh': 'echo a' });
    const projB = tmpProjectWith({ 'b.sh': 'echo b', 'c.sh': 'echo c' });
    // mock config 可变注入：load() 每次返回当前配置快照（模拟 loadConfig 读盘返回新对象——过期快照缺陷的触发条件）
    let cfg: AppConfig = configWith(projA);
    const { rows, scan } = useScripts({ load: () => cfg });

    scan('proj-b');
    expect(rows.value).toEqual([]); // 会话开始时项目未建 → 扫不到
    expect(useLogs().logs.value.map((l) => l.message)).toContain('扫描完成: 0 个项目, 0 个脚本');

    // 会话内向导新建项目（config.json 变化——loadConfig 重读返回新快照）
    cfg = configWith(projA, { ...projB, name: 'proj-b' });
    scan('proj-b'); // 修复前：composable 创建时的一次性快照无 proj-b → 「0 个项目」，需重启 TUI

    expect(rows.value.map((s) => s.name)).toEqual(['b.sh', 'c.sh']);
    expect(useLogs().logs.value.map((l) => l.message)).toContain('扫描完成: 1 个项目, 2 个脚本');
  });
});

// ---------- ScriptsPanel（R20：Projects 动作浮层；旧 DeployPanel j/k/Enter/p 能力迁移） ----------

describe('tui/ScriptsPanel（R20 浮层）', () => {
  const ROWS: DeployScript[] = [
    { project: 'proj-a', name: 'deploy.sh', path: '/srv/proj-a/deploy/deploy.sh', lastResult: 'success' },
    { project: 'proj-b', name: 'docs.sh', path: '/srv/proj-b/deploy/docs.sh', lastResult: 'fail' },
    { project: 'proj-c', name: 'clean.sh', path: '/srv/proj-c/deploy/clean.sh' },
  ];

  it('渲染字段：标题带项目名、project/name、结果标记（✓/✗）、running 指示', async () => {
    const { frame } = await mountWithProps(ScriptsPanel, {
      project: 'proj-a',
      rows: ROWS,
      running: 'proj-c/clean.sh',
    });
    const out = frame();

    expect(out).toContain('Scripts 脚本');
    expect(out).toContain('proj-a'); // 标题带项目（项目动作浮层）
    expect(out).toContain('proj-a/deploy.sh');
    expect(out).toContain('proj-b/docs.sh');
    expect(out).toContain('proj-c/clean.sh');
    expect(out).toContain('✓');
    expect(out).toContain('✗');
    expect(out).toContain('running...');
    expect(out).toContain('Esc 返回');
  });

  it('空列表显示（暂无部署脚本）', async () => {
    const { frame } = await mountWithProps(ScriptsPanel, { project: 'proj-a', rows: [], running: null });
    expect(frame()).toContain('暂无部署脚本');
  });

  it('R21 锚：Enter 执行走 ConfirmModal——y 确认才发 run（空参）、n 取消不发、弹窗期 j 不漂移', async () => {
    const runs: [string, string[]][] = [];
    const { write, frame } = await mountWithProps(ScriptsPanel, {
      project: 'proj-a',
      rows: ROWS,
      running: null,
      onRun: (script: DeployScript, args: string[]) => runs.push([script.name, args]),
    });

    await write('\r'); // enter → 确认弹窗（选中第 1 行）
    expect(frame()).toContain('确认执行脚本 proj-a/deploy.sh');
    await write('j'); // 弹窗期 j 不改选中
    await write('n'); // 取消
    expect(runs).toEqual([]);

    await write('\r'); // 重开确认：目标仍是第 1 行（未漂移）
    expect(frame()).toContain('确认执行脚本 proj-a/deploy.sh');
    await write('y');
    expect(runs).toEqual([['deploy.sh', []]]);
  });

  it('p 传参执行（旧 InputModal 语义）：参数弹窗输入 → 确认弹窗（含参数）→ y 发 run 带参', async () => {
    const runs: [string, string[]][] = [];
    const { write, frame } = await mountWithProps(ScriptsPanel, {
      project: 'proj-a',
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
    await write('\r'); // 参数弹窗 Enter → 进确认弹窗

    expect(frame()).toContain('确认执行脚本 proj-a/deploy.sh');
    expect(frame()).toContain('（参数: a b）');
    expect(runs).toEqual([]); // 确认前不执行
    await write('y');
    expect(runs).toEqual([['deploy.sh', ['a', 'b']]]);
  });

  it('Esc 关闭浮层（emit close）；参数弹窗 Esc 只取消参数、确认弹窗 Esc 只取消确认', async () => {
    const runs: [string, string[]][] = [];
    let closed = 0;
    const { write } = await mountWithProps(ScriptsPanel, {
      project: 'proj-a',
      rows: ROWS,
      running: null,
      onRun: (script: DeployScript, args: string[]) => runs.push([script.name, args]),
      onClose: () => closed++,
    });

    await write('p');
    await write('\x1b'); // 取消参数弹窗，浮层仍在
    expect(closed).toBe(0);

    await write('\r');
    await write('\x1b'); // 取消确认弹窗，浮层仍在
    expect(closed).toBe(0);
    expect(runs).toEqual([]);

    await write('\x1b'); // 无弹窗时 Esc = 关闭浮层
    expect(closed).toBe(1);
  });

  it('j/k 移动选中、f 发 refresh', async () => {
    const runs: [string, string[]][] = [];
    let refreshed = 0;
    const { write } = await mountWithProps(ScriptsPanel, {
      project: 'proj-a',
      rows: ROWS,
      running: null,
      onRun: (script: DeployScript, args: string[]) => runs.push([script.name, args]),
      onRefresh: () => refreshed++,
    });

    await write('j');
    await write('\r');
    await write('y'); // 确认执行第 2 行
    await write('f');

    expect(runs).toEqual([['docs.sh', []]]);
    expect(refreshed).toBe(1);
  });

  // ---------- M2 终审修复（R23 同类缺陷收口）：absolute 出列浮层一律带背景+显式色，不透字 ----------

  /** 12 行长脚本夹具（deploy-00..11；弹窗 top3 矩形盖住 01-09，00/10/11 在矩形外） */
  function manyScripts(): DeployScript[] {
    return Array.from({ length: 12 }, (_, i) => ({
      project: 'proj',
      name: `deploy-${String(i).padStart(2, '0')}.sh`,
      path: `/srv/proj/deploy/deploy-${String(i).padStart(2, '0')}.sh`,
    }));
  }

  it('【Important 锚】长脚本列表 p 传参弹窗不透字：弹窗矩形内被盖行不透出、三行内容可读', async () => {
    const { write, frame } = await mountWithProps(ScriptsPanel, {
      project: 'proj',
      rows: manyScripts(),
      running: null,
    });

    await write('p');
    const out = frame();

    // 弹窗三行内容可读（旧 InputModal 文案）
    expect(out).toContain('执行: proj/deploy-00.sh'); // 标题=选中脚本全名
    expect(out).toContain('参数:');
    expect(out).toContain('[Enter] 执行 [Esc] 取消');

    // 不透字：弹窗矩形盖住的 01-09 行名不得透出（修复前 deploy-02/04/06/08.sh 整行透出、03/05/07/09 碎片混入弹窗内部）
    for (let i = 1; i <= 9; i++) {
      expect(out).not.toContain(`deploy-${String(i).padStart(2, '0')}.sh`);
    }
    // 弹窗矩形外上下行仍可见（弹窗只盖该盖的）
    expect(out).toContain('proj/deploy-10.sh');
    expect(out).toContain('proj/deploy-11.sh');

    await write('\x1b'); // 收尾关闭弹窗
  });

  it('【Important 锚】传参弹窗属性存在：backgroundColor 铺满（40m 整段涂底）+ 文案显式色（标题黄/正文白/键位白+dim）', async () => {
    const { write, frame } = await mountWithProps(
      ScriptsPanel,
      { project: 'proj', rows: manyScripts(), running: null },
      'truecolor',
    );

    await write('p');
    const out = frame();

    // 背景铺满：黑底 40m 出现且整段空白全涂（下层行不再从未涂单元透出）
    const ESC = String.fromCharCode(27);
    expect(out).toContain(ESC + '[40m');
    expect(out).toMatch(new RegExp(ESC + '\\[40m {40,}' + ESC + '\\[49m'));

    // 样式存在性断言（防渲染器升级误红）：40m 铺满 + 样式 SGR（bold/黄/白/dim）各自存在 + 三行文案可读，
    // 不再断言 SGR 码序拼接（渲染器升级可能合并/换序输出 SGR，顺序锚属实现细节）
    for (const sgr of ['[1m', '[33m', '[37m', '[2m']) {
      expect(out).toContain(ESC + sgr);
    }
    expect(out).toContain('执行: proj/deploy-00.sh'); // 标题=选中脚本全名
    expect(out).toContain('参数:');
    expect(out).toContain('[Enter] 执行 [Esc] 取消');

    await write('\x1b'); // 收尾关闭弹窗
  });
});
