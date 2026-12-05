import { describe, it, expect } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { h, nextTick, type Component } from 'vue';
import { createApp } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
import {
  useDeployRun,
  DEPLOY_STEPS,
  type StepVm,
} from '../../src/tui/composables/useDeployRun';
import DeployPanel from '../../src/tui/components/DeployPanel.vue';
import { LOGS_LIMIT } from '../../src/tui/composables/useLogs';
import type { DeployEvent, DeployOptions, DeployResult, StepName } from '../../src/core/deploy';
import type { DeployYaml } from '../../src/core/types';
import type { AppConfig } from '../../src/types';

// ---------- 公共测试夹具 ----------

function tmpProject(yaml: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  writeFileSync(resolve(dir, 'deploy.yaml'), yaml, 'utf-8');
  return dir;
}

function configWith(...projects: { name: string; path: string }[]): AppConfig {
  return { servers: [], tunnels: [], projects: projects.map((p) => ({ ...p, deployDir: 'deploy' })) };
}

function ev(step: StepName, status: DeployEvent['status'], line?: string): DeployEvent {
  return { step, status, line };
}

/** 记录调用的假 runDeploy：按脚本回放事件再返回结果 */
function fakeRun(events: DeployEvent[], result: DeployResult) {
  const calls: { cwd: string; name: string }[] = [];
  const run = async (project: DeployYaml, opts: DeployOptions): Promise<DeployResult> => {
    calls.push({ cwd: opts.cwd, name: project.name });
    for (const e of events) opts.onEvent(e);
    return result;
  };
  return { calls, run };
}

function statusMap(steps: readonly StepVm[]): Record<string, string> {
  return Object.fromEntries(steps.map((s) => [s.key, s.status]));
}

/** 以包装根组件带 props 挂载（test-host-bridge），返回最近一帧 */
async function mountWithProps(root: Component, props: Record<string, unknown>) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let frame = '';
  const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
  const app = createApp({ setup: () => () => h(root, props) });
  bridge.mount(app, { stdin, stdout, color: false });
  await app.waitUntilRenderFlush();
  await nextTick();
  return { app, frame: () => frame };
}

// ---------- useDeployRun（DeployEvent → 步骤条映射 / 失败即停 / post 步） ----------

describe('tui/useDeployRun 步骤事件映射（R10 含 post）', () => {
  it('步骤条顺序=update→pre→build→up→nginx→health→post；start→running、ok→ok、warn 只进日志不改步骤', async () => {
    const dir = tmpProject('name: deploy-cli-test\ntype: image\nimage: nginx:alpine\n');
    const { calls, run } = fakeRun(
      [
        ev('update', 'start', 'git -C /x pull'),
        ev('update', 'ok'),
        ev('build', 'warn', 'static 型项目不执行 build，deploy.build 已忽略'),
        ev('build', 'start', 'docker compose build'),
        ev('build', 'ok'),
        ev('up', 'start', 'docker compose -f docker-compose.yml up -d'),
        ev('up', 'ok'),
        ev('nginx', 'start'),
        ev('nginx', 'ok'),
        ev('health', 'start', 'http://127.0.0.1:3000/health'),
        ev('health', 'ok'),
        ev('post', 'start'),
        ev('post', 'ok'),
      ],
      { ok: true },
    );
    const w = useDeployRun({ load: () => configWith({ name: 'deploy-cli-test', path: dir }), run });

    expect(DEPLOY_STEPS).toEqual(['update', 'pre', 'build', 'up', 'nginx', 'health', 'post']);
    await w.start('deploy-cli-test');

    expect(calls).toEqual([{ cwd: dir, name: 'deploy-cli-test' }]);
    expect(statusMap(w.steps.value)).toEqual({
      update: 'ok',
      pre: 'skipped', // 无钩子未执行 → 跳过
      build: 'ok',
      up: 'ok',
      nginx: 'ok',
      health: 'ok',
      post: 'ok',
    });
    expect(w.done.value).toBe('ok');
    expect(w.running.value).toBe(false);
    // 日志流：命令原文 / ✓ / ⚠ 分列；post 步有落点
    expect(w.lines.value).toContain('[update] git -C /x pull');
    expect(w.lines.value).toContain('[build] ⚠ static 型项目不执行 build，deploy.build 已忽略');
    expect(w.lines.value.some((l) => l.startsWith('[post]'))).toBe(true);
  });

  it('失败即停视觉呈现：build fail → up/nginx/health/post 全标「跳过」+ failedStep', async () => {
    const dir = tmpProject('name: deploy-cli-test\ntype: compose\n');
    const { run } = fakeRun(
      [
        ev('build', 'start', 'docker compose build'),
        ev('build', 'fail', 'docker compose build 失败：no such service'),
      ],
      { ok: false, failedStep: 'build' },
    );
    const w = useDeployRun({ load: () => configWith({ name: 'deploy-cli-test', path: dir }), run });

    await w.start('deploy-cli-test');

    expect(statusMap(w.steps.value)).toEqual({
      update: 'skipped',
      pre: 'skipped',
      build: 'fail',
      up: 'skipped',
      nginx: 'skipped',
      health: 'skipped',
      post: 'skipped',
    });
    expect(w.done.value).toBe('fail');
    expect(w.failedStep.value).toBe('build');
    expect(w.lines.value).toContain('[build] ✗ docker compose build 失败：no such service');
  });

  it('成功收尾：未执行步骤（配置跳过）补「跳过」；运行中拒绝二次 start', async () => {
    const dir = tmpProject('name: deploy-cli-test\ntype: static\nroot: ./dist\n');
    let release: ((r: DeployResult) => void) | undefined;
    let runs = 0;
    const w = useDeployRun({
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      run: async (project, opts) => {
        runs++;
        opts.onEvent(ev('health', 'start'));
        opts.onEvent(ev('health', 'ok'));
        return await new Promise<DeployResult>((resolve) => (release = resolve));
      },
    });

    const first = w.start('deploy-cli-test');
    await nextTick();
    expect(w.running.value).toBe(true);
    await w.start('deploy-cli-test'); // 运行中：拒绝
    expect(runs).toBe(1);

    release?.({ ok: true });
    await first;
    expect(w.running.value).toBe(false);
    expect(w.done.value).toBe('ok');
    expect(statusMap(w.steps.value)).toEqual({
      update: 'skipped',
      pre: 'skipped',
      build: 'skipped',
      up: 'skipped',
      nginx: 'skipped',
      health: 'ok',
      post: 'skipped',
    });
  });

  it('未找到项目 / 坏配置：错误日志 + 不启动流水线', async () => {
    const dirBad = tmpProject('name: deploy-cli-test\ntype: nope\n');
    let runs = 0;
    const w = useDeployRun({
      load: () => configWith({ name: 'deploy-cli-test', path: dirBad }),
      run: async () => {
        runs++;
        return { ok: true };
      },
    });

    await w.start('missing-project');
    expect(runs).toBe(0);
    expect(w.done.value).toBeUndefined();

    await w.start('deploy-cli-test'); // 坏配置（type 非法）
    expect(runs).toBe(0);
    expect(w.steps.value.every((s) => s.status === 'pending')).toBe(true);
  });

  it(`Rec 5：lines 环形截断 LOGS_LIMIT 行——超出丢最旧、保最新（防长部署无界增长）`, async () => {
    const dir = tmpProject('name: deploy-cli-test\ntype: image\nimage: nginx:alpine\n');
    // 超上限 50 行的事件流（start 事件进 lines 且带行文，行文可辨识序号）
    const events: DeployEvent[] = [];
    for (let i = 0; i < LOGS_LIMIT + 50; i++) events.push(ev('update', 'start', `line-${i}`));
    const { run } = fakeRun(events, { ok: true });
    const w = useDeployRun({ load: () => configWith({ name: 'deploy-cli-test', path: dir }), run });

    await w.start('deploy-cli-test');

    expect(w.lines.value.length).toBe(LOGS_LIMIT);
    // 丢最旧（line-0..49 不在）、保最新（末行=line-2049）
    expect(w.lines.value[0]).toBe('[update] line-50');
    expect(w.lines.value[w.lines.value.length - 1]).toBe(`[update] line-${LOGS_LIMIT + 49}`);
    expect(w.lines.value).not.toContain('[update] line-0');
  });
});

// ---------- DeployPanel（步骤条渲染 + 失败即停「跳过」显示） ----------

describe('tui/DeployPanel', () => {
  const STEPS: StepVm[] = DEPLOY_STEPS.map((key) => ({
    key,
    label:
      key === 'post'
        ? 'post 后置钩子'
        : key === 'update'
          ? 'update 更新'
          : key === 'nginx'
            ? 'nginx 站点配置'
            : key === 'health'
              ? 'health 健康检查'
              : key,
    status: 'pending',
  }));

  it('渲染步骤条七步（顺序含 post）与空态提示', async () => {
    const empty = await mountWithProps(DeployPanel, { steps: STEPS, lines: [], running: false });
    expect(empty.frame()).toContain('3. Deploy 部署');
    expect(empty.frame()).toContain('暂无部署任务');

    const { frame } = await mountWithProps(DeployPanel, {
      projectName: 'deploy-cli-test',
      steps: STEPS.map((s) => (s.key === 'update' ? { ...s, status: 'ok' } : s)),
      lines: ['[update] ✓'],
      running: true,
      done: undefined,
    });
    const out = frame();
    expect(out).toContain('部署中: deploy-cli-test');
    for (const key of ['update', 'pre', 'build', 'up', 'nginx', 'health', 'post']) {
      expect(out).toContain(key);
    }
    expect(out).toContain('[update] ✓');
  });

  it('失败即停显示：fail 步「失败」、后续步骤「跳过」、汇总含失败步骤', async () => {
    const failed: StepVm[] = STEPS.map((s) =>
      s.key === 'build'
        ? { ...s, status: 'fail' as const }
        : ['up', 'nginx', 'health', 'post'].includes(s.key)
          ? { ...s, status: 'skipped' as const }
          : s.key === 'update' || s.key === 'pre'
            ? { ...s, status: 'ok' as const }
            : s,
    );
    const { frame } = await mountWithProps(DeployPanel, {
      projectName: 'deploy-cli-test',
      steps: failed,
      lines: ['[build] ✗ docker compose build 失败'],
      running: false,
      done: 'fail',
      failedStep: 'build',
    });
    const out = frame();

    expect(out).toContain('部署失败: deploy-cli-test（步骤: build）');
    expect(out).toContain('失败');
    // up/nginx/health/post 四个后续步骤全标「跳过」
    const skipCount = out.split('跳过').length - 1;
    expect(skipCount).toBe(4);
    expect(out).toContain('[build] ✗ docker compose build 失败');
  });

  it('成功汇总渲染', async () => {
    const { frame } = await mountWithProps(DeployPanel, {
      projectName: 'deploy-cli-test',
      steps: STEPS.map((s) => ({ ...s, status: 'ok' })),
      lines: [],
      running: false,
      done: 'ok',
    });
    expect(frame()).toContain('部署成功: deploy-cli-test');
  });
});
