import { describe, it, expect, beforeEach } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { h, nextTick, type Component } from 'vue';
import { Box, createApp, type TuiInputEvent } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
import ProjectsPanel from '../../src/tui/components/ProjectsPanel.vue';
import ContainersPanel from '../../src/tui/components/ContainersPanel.vue';
import StatusPanel from '../../src/tui/components/StatusPanel.vue';
import ConfirmModal from '../../src/tui/components/ConfirmModal.vue';
import OutputPanel from '../../src/tui/components/OutputPanel.vue';
import { useProjects, type ProjectRowVm } from '../../src/tui/composables/useProjects';
import { useContainers, type ContainerRowVm } from '../../src/tui/composables/useContainers';
import { useHealth, type HealthRowVm } from '../../src/tui/composables/useHealth';
import { useLogs, LOGS_LIMIT } from '../../src/tui/composables/useLogs';
import type { ExecResult } from '../../src/core/exec';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { AppConfig, LogEntry } from '../../src/types';

// ---------- 公共测试夹具（口径同 tests/cli/status.test.ts） ----------

function ok(): ExecResult {
  return { code: 0, stdout: '', stderr: '' };
}

function tmpProject(yaml: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  writeFileSync(resolve(dir, 'deploy.yaml'), yaml, 'utf-8');
  return dir;
}

function configWith(...projects: { name: string; path: string }[]): AppConfig {
  return { servers: [], tunnels: [], projects: projects.map((p) => ({ ...p, deployDir: 'deploy' })) };
}

function container(name: string, state: 'running' | 'exited'): ContainerInfo {
  return {
    id: `id-${name}`,
    name,
    image: 'nginx:alpine',
    state,
    status: state === 'running' ? 'Up 2 minutes' : 'Exited (0) 5 minutes ago',
    ports: '0.0.0.0:8080->80/tcp',
  };
}

function fakeDocker(overrides: Partial<DockerApi> = {}): DockerApi {
  return {
    async listContainers() {
      return [];
    },
    async logs() {
      return ok();
    },
    async composeUp() {
      return ok();
    },
    async composeDown() {
      return ok();
    },
    async composeBuild() {
      return ok();
    },
    async restart() {
      return ok();
    },
    async stop() {
      return ok();
    },
    async remove() {
      return ok();
    },
    ...overrides,
  };
}

const emptyNginx = { listSites: async () => [] };

/** 以包装根组件带 props 挂载（test-host-bridge 真实输入管道），返回 bridge 写入器与最近一帧 */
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

// ---------- useProjects（Task 5：Projects 数据面） ----------

describe('tui/useProjects 项目列表 ViewModel', () => {
  it('rows 映射 NAME/PATH/TYPE/ERROR：好项目带 type，坏配置降级 type "-" + ERROR 原因', () => {
    const dirA = tmpProject('name: proj-a\ntype: static\nroot: ./dist\n');
    const dirB = tmpProject('name: proj-b\ntype: nope\n');
    const { rows, error, refresh } = useProjects({
      load: () => configWith({ name: 'proj-a', path: dirA }, { name: 'proj-b', path: dirB }),
    });
    refresh();

    expect(error.value).toBeUndefined();
    expect(rows.value).toEqual([
      { name: 'proj-a', path: dirA, type: 'static', error: undefined },
      { name: 'proj-b', path: dirB, type: '-', error: expect.stringContaining('type 非法') },
    ]);
  });

  it('注册表读取失败降级：空列表 + 错误提示（面板可显示单行错误）', () => {
    const { rows, error, refresh } = useProjects({
      load: () => {
        throw new Error('配置文件损坏');
      },
    });
    refresh();

    expect(rows.value).toEqual([]);
    expect(error.value).toContain('配置文件损坏');
  });
});

// ---------- useContainers（Task 5：Containers 数据面 + T2#3 日志 sink） ----------

describe('tui/useContainers 容器列表/动作/日志跟随', () => {
  beforeEach(() => {
    useLogs().clear();
  });

  it('refresh 映射 NAME/IMAGE/STATE/PORTS，all 口径含已停止容器', async () => {
    const listOpts: { all?: boolean; name?: string }[] = [];
    const docker = fakeDocker({
      async listContainers(o) {
        listOpts.push(o ?? {});
        return [container('web-1', 'running'), container('db-1', 'exited')];
      },
    });
    const { rows, refresh } = useContainers({ docker });
    await refresh();

    expect(listOpts).toEqual([{ all: true }]);
    expect(rows.value.map((c) => [c.name, c.image, c.state, c.ports])).toEqual([
      ['web-1', 'nginx:alpine', 'running', '0.0.0.0:8080->80/tcp'],
      ['db-1', 'nginx:alpine', 'exited', '0.0.0.0:8080->80/tcp'],
    ]);
  });

  it('列表失败降级：空列表 + 错误提示', async () => {
    const docker = fakeDocker({
      async listContainers() {
        throw new Error('docker 不可用');
      },
    });
    const { rows, error, refresh } = useContainers({ docker });
    await refresh();

    expect(rows.value).toEqual([]);
    expect(error.value).toContain('docker 不可用');
  });

  it('restart/stop/remove 转发 docker 并返回 ExecResult（R18：force 透传）', async () => {
    const calls: string[] = [];
    const docker = fakeDocker({
      async restart(n) {
        calls.push(`restart:${n}`);
        return { code: 0, stdout: 'restarted', stderr: '' };
      },
      async stop(n) {
        calls.push(`stop:${n}`);
        return ok();
      },
      async remove(n, o) {
        calls.push(`remove:${n}:${o?.force === true}`);
        return ok();
      },
    });
    const { restart, stop, remove } = useContainers({ docker });

    const result = await restart('web-1');
    await stop('db-1');
    await remove('old-1');
    await remove('old-2', { force: true });

    expect(calls).toEqual(['restart:web-1', 'stop:db-1', 'remove:old-1:false', 'remove:old-2:true']);
    expect(result.stdout).toBe('restarted');
  });

  it('followLogs：tail 200 + follow，onLine 接 useLogs pushLine（stdout=info / stderr=error）', async () => {
    const seen: { name: string; tail?: number; follow?: boolean }[] = [];
    const docker = fakeDocker({
      async logs(idOrName, o) {
        seen.push({ name: idOrName, tail: o?.tail, follow: o?.follow });
        o?.onLine?.('正常输出行', 'stdout');
        o?.onLine?.('错误输出行', 'stderr');
        return ok();
      },
    });
    const { followLogs, following } = useContainers({ docker });

    await followLogs('web-1');

    expect(seen).toEqual([{ name: 'web-1', tail: 200, follow: true }]);
    expect(useLogs().logs.value.map((l) => [l.level, l.message])).toEqual(
      expect.arrayContaining([
        ['info', '正常输出行'],
        ['error', '错误输出行'],
      ]),
    );
    expect(following.value).toBeUndefined();
  });

  it('followLogs 进行中拒绝二次跟随（防多路 follow 泄漏）', async () => {
    const calls: string[] = [];
    let release: ((r: ExecResult) => void) | undefined;
    const docker = fakeDocker({
      logs(idOrName) {
        calls.push(idOrName);
        return new Promise<ExecResult>((resolve) => (release = resolve));
      },
    });
    const { followLogs, following } = useContainers({ docker });

    const first = followLogs('web-1');
    await nextTick();
    expect(following.value).toBe('web-1');
    await followLogs('db-1');
    expect(calls).toEqual(['web-1']);

    release?.(ok());
    await first;
    expect(following.value).toBeUndefined();
  });

  it('stopFollowLogs 停止跟随：abort 贯穿 docker.logs（signal 只增不破），following 清空且不误报中断错误', async () => {
    useLogs().clear();
    let seenSignal: AbortSignal | undefined;
    const docker = fakeDocker({
      logs(_idOrName, o) {
        seenSignal = o?.signal;
        // 长连跟随：abort 时以 code 130 落定（core/exec 的 abort 语义）
        return new Promise<ExecResult>((resolve) => {
          o?.signal?.addEventListener('abort', () => resolve({ code: 130, stdout: '', stderr: '' }), { once: true });
        });
      },
    });
    const { followLogs, stopFollowLogs, following } = useContainers({ docker });

    const first = followLogs('web-1');
    await nextTick();
    expect(following.value).toBe('web-1');

    stopFollowLogs();
    await first;

    expect(seenSignal?.aborted).toBe(true);
    expect(following.value).toBeUndefined();
    const entries = useLogs().logs.value.map((l) => [l.level, l.message]);
    expect(entries).toContainEqual(['info', '已停止跟随容器日志: web-1']);
    // 停止是用户主动动作，不得报「跟随中断/失败」错误
    expect(entries.filter(([level]) => level === 'error')).toEqual([]);
  });
});

// ---------- useHealth（Task 5：Status 聚合 + T2#10 单行降级 UI 面） ----------

describe('tui/useHealth 健康聚合 ViewModel', () => {
  it('聚合口径与 CLI status 一致：CONTAINERS（n/m running/无容器）· HTTP（状态码/FAIL/-）· NGINX（✓/✗/-）', async () => {
    const dirA = tmpProject('name: proj-a\ntype: static\nroot: ./dist\nhealthUrl: http://127.0.0.1:1/health\n');
    const dirB = tmpProject('name: proj-b\ntype: static\nroot: ./dist\n');
    const docker = fakeDocker({
      async listContainers(o) {
        return o?.name === 'proj-a' ? [container('proj-a-1', 'running'), container('proj-a-2', 'exited')] : [];
      },
    });
    const { rows, refresh } = useHealth({
      load: () => configWith({ name: 'proj-a', path: dirA }, { name: 'proj-b', path: dirB }),
      docker,
      nginx: { listSites: async () => ['proj-a'] },
    });
    await refresh();

    // healthUrl 指向关闭端口 → FAIL；proj-a 有 2 容器 1 running、conf 在位 ✓；proj-b 无容器、conf 不在 ✗
    expect(rows.value.map(({ name, containers, http, nginx }) => ({ name, containers, http, nginx }))).toEqual([
      { name: 'proj-a', containers: '1/2 running', http: 'FAIL', nginx: '✓' },
      { name: 'proj-b', containers: '无容器', http: '-', nginx: '✗' },
    ]);
  });

  it('单项目检查失败降级「检查失败」行 + 其余行继续（M2-T2 #10 的 UI 面）', async () => {
    const dirA = tmpProject('name: proj-a\ntype: static\nroot: ./dist\n');
    const dirB = tmpProject('name: proj-b\ntype: static\nroot: ./dist\n');
    const docker = fakeDocker({
      async listContainers(o) {
        if (o?.name === 'proj-b') throw new Error('docker 挂起');
        return [container('proj-a-1', 'running')];
      },
    });
    const { rows, refresh } = useHealth({
      load: () => configWith({ name: 'proj-a', path: dirA }, { name: 'proj-b', path: dirB }),
      docker,
      nginx: emptyNginx,
    });
    await refresh();

    const [a, b] = rows.value;
    expect(a).toMatchObject({ name: 'proj-a', containers: '1/1 running' });
    expect(b).toMatchObject({ name: 'proj-b', containers: '检查失败', http: '-', nginx: '-' });
    expect(b?.error).toContain('proj-b');
    expect(b?.error).toContain('docker 挂起');
  });

  it('坏配置降级「配置不可用」行（与 CLI status 同口径）', async () => {
    const dirB = tmpProject('name: proj-b\ntype: nope\n');
    const { rows, refresh } = useHealth({
      load: () => configWith({ name: 'proj-b', path: dirB }),
      docker: fakeDocker(),
      nginx: emptyNginx,
    });
    await refresh();

    expect(rows.value[0]).toMatchObject({ name: 'proj-b', containers: '配置不可用', http: '-', nginx: '-' });
    expect(rows.value[0]?.error).toContain('配置不可用');
  });

  it('T5#4：抛错分支 seq 判定——过期刷新的 load 异常不得覆盖新状态', async () => {
    const dirA = tmpProject('name: proj-a\ntype: static\nroot: ./dist\n');
    let reentered = false;
    let inner: Promise<void> | undefined;
    // 重入触发过期：load 首次调用先推进 seq（重入 refresh）再抛错——本次刷新立即过期，
    // 抛错分支若无 seq 判定会把 rows 清空/error 写脏，覆盖重入刷新的新状态
    const h = useHealth({
      load: () => {
        if (!reentered) {
          reentered = true;
          inner = h.refresh();
          throw new Error('配置文件损坏');
        }
        return configWith({ name: 'proj-a', path: dirA });
      },
      docker: fakeDocker({
        async listContainers() {
          return [container('proj-a-1', 'running')];
        },
      }),
      nginx: emptyNginx,
    });

    await h.refresh(); // my=1：load 重入 refresh（seq=2）后抛错 → 过期写须被丢弃
    await inner;

    expect(h.error.value).toBeUndefined(); // 过期异常不得覆盖
    expect(h.rows.value.map((r) => r.name)).toEqual(['proj-a']); // 过期清空不得覆盖
  });
});

// ---------- ProjectsPanel（渲染字段 + 动作事件出口） ----------

describe('tui/ProjectsPanel', () => {
  const ROWS: ProjectRowVm[] = [
    { name: 'proj-a', path: '/srv/proj-a', type: 'compose', error: undefined },
    { name: 'proj-b', path: '/srv/proj-b', type: '-', error: 'type 非法: nope' },
  ];

  it('渲染字段：NAME/PATH/TYPE/ERROR 表头与各行值（含坏配置 ERROR）', async () => {
    const { frame } = await mountWithProps(ProjectsPanel, { rows: ROWS });
    const out = frame();

    expect(out).toContain('1. Projects 项目');
    for (const col of ['NAME', 'PATH', 'TYPE', 'ERROR']) expect(out).toContain(col);
    expect(out).toContain('proj-a');
    expect(out).toContain('/srv/proj-a');
    expect(out).toContain('compose');
    expect(out).toContain('proj-b');
    expect(out).toContain('type 非法');
  });

  it('动作事件出口：d 按选中行发 deploy、f 发 refresh（部署接线留 T6）', async () => {
    const deployed: string[] = [];
    let refreshed = 0;
    const { write } = await mountWithProps(ProjectsPanel, {
      rows: ROWS,
      onDeploy: (name: string) => deployed.push(name),
      onRefresh: () => refreshed++,
    });

    await write('d');
    await write('j');
    await write('d');
    await write('f');

    expect(deployed).toEqual(['proj-a', 'proj-b']);
    expect(refreshed).toBe(1);
  });

  it('R20：r 按选中行发 scripts（脚本浮层的项目动作入口）', async () => {
    const scripted: string[] = [];
    const { write } = await mountWithProps(ProjectsPanel, {
      rows: ROWS,
      onScripts: (name: string) => scripted.push(name),
    });

    await write('r');
    await write('j');
    await write('r');

    expect(scripted).toEqual(['proj-a', 'proj-b']);
  });

  it('空列表显示（暂无项目）', async () => {
    const { frame } = await mountWithProps(ProjectsPanel, { rows: [] });
    expect(frame()).toContain('（暂无项目）');
  });
});

// ---------- ConfirmModal（破坏性动作二次确认——spec §6.3） ----------

describe('tui/ConfirmModal', () => {
  /** R23：ConfirmModal absolute 出列布局锚定父内容盒——独立挂载需给定尺寸父容器（真实环境=面板主区，80x24 下 ≥10 行恒可容） */
  function inSizedHost(props: Record<string, unknown>): Component {
    return {
      setup: () => () => h(Box, { width: 70, height: 10, flexDirection: 'column' }, () => [h(ConfirmModal, props)]),
    } as Component;
  }

  it('visible 渲染确认文案与键位提示；y/enter 确认、n/escape 取消', async () => {
    const confirmed: number[] = [];
    const cancelled: number[] = [];
    const base = {
      visible: true,
      message: '确认重启容器 web-1？',
      onConfirm: () => confirmed.push(1),
      onCancel: () => cancelled.push(1),
    };

    const a = await mountWithProps(inSizedHost({ ...base }), {});
    expect(a.frame()).toContain('确认重启容器 web-1？');
    expect(a.frame()).toContain('[y] 确认');
    await a.write('y');

    const b = await mountWithProps(inSizedHost({ ...base }), {});
    await b.write('\r'); // enter

    const c = await mountWithProps(inSizedHost({ ...base }), {});
    await c.write('n');

    const d = await mountWithProps(inSizedHost({ ...base }), {});
    await d.write('\x1b'); // escape

    expect(confirmed).toEqual([1, 1]);
    expect(cancelled).toEqual([1, 1]);
  });

  it('不可见时不响应 y/n', async () => {
    let fired = 0;
    const { write } = await mountWithProps(
      inSizedHost({
        visible: false,
        message: '确认重启容器 web-1？',
        onConfirm: () => fired++,
        onCancel: () => fired++,
      }),
      {},
    );

    await write('y');
    await write('n');
    expect(fired).toBe(0);
  });

  it('M3 递延 #5：超长容器名 message 全名完整可达——wrap 承载不静默截断（安全核对内容）', async () => {
    // 100+ 字符容器名，每 8 字符一段唯一标记（s00..s12）：截断会丢尾段，断字会拆段——两头都逮住
    const segs = Array.from({ length: 13 }, (_, i) => `s${String(i).padStart(2, '0')}xxxxxx`);
    const name = `deploy-cli-test-${segs.join('')}`;
    const { frame } = await mountWithProps(
      inSizedHost({
        visible: true,
        message: `将停止并强制删除容器 ${name}？`,
        onConfirm: () => {},
        onCancel: () => {},
      }),
      {},
    );

    // 全名完整可达：去掉边框/空白后逐段核对（wrap 折行不得断字丢字、不得尾部静默截断）
    const stripped = frame().replace(/[\s│╭╮╰╯─]+/g, '');
    for (const seg of segs) {
      expect(stripped, `段 ${seg} 必须完整可达`).toContain(seg);
    }
  });
});

// ---------- ContainersPanel（渲染字段 + 日志跟随 + 确认流） ----------

describe('tui/ContainersPanel', () => {
  const ROWS: ContainerRowVm[] = [
    { id: 'c1', name: 'web-1', image: 'nginx:alpine', state: 'running', status: 'Up 2 minutes', ports: '0.0.0.0:8080->80/tcp' },
    { id: 'c2', name: 'db-1', image: 'postgres:16', state: 'exited', status: 'Exited (0)', ports: '' },
  ];

  it('渲染字段：NAME/IMAGE/STATE/PORTS 表头与各行值', async () => {
    const { frame } = await mountWithProps(ContainersPanel, { rows: ROWS });
    const out = frame();

    expect(out).toContain('2. Containers 容器');
    for (const col of ['NAME', 'IMAGE', 'STATE', 'PORTS']) expect(out).toContain(col);
    expect(out).toContain('web-1');
    expect(out).toContain('nginx:alpine');
    expect(out).toContain('running');
    expect(out).toContain('0.0.0.0:8080->80/tcp');
    expect(out).toContain('postgres:16');
    expect(out).toContain('exited');
  });

  it('日志跟随：l 按选中行发 logs 事件（接入 OutputPanel/useLogs 由 composable 完成）', async () => {
    const wanted: string[] = [];
    const { write } = await mountWithProps(ContainersPanel, {
      rows: ROWS,
      onLogs: (name: string) => wanted.push(name),
    });

    await write('l');
    await write('j');
    await write('l');

    expect(wanted).toEqual(['web-1', 'db-1']);
  });

  it('确认流：r/s/x 先弹 ConfirmModal，y 确认后才发动作事件', async () => {
    const restarted: string[] = [];
    const stopped: string[] = [];
    const removed: string[] = [];
    const props = {
      rows: ROWS,
      onRestart: (n: string) => restarted.push(n),
      onStop: (n: string) => stopped.push(n),
      onRemove: (n: string) => removed.push(n),
    };

    const a = await mountWithProps(ContainersPanel, { ...props });
    await a.write('r');
    expect(a.frame()).toContain('确认重启容器 web-1？');
    await a.write('y');
    expect(a.frame()).not.toContain('确认重启容器');
    expect(restarted).toEqual(['web-1']);

    const b = await mountWithProps(ContainersPanel, { ...props });
    await b.write('s');
    expect(b.frame()).toContain('确认停止容器 web-1？');
    await b.write('y');
    expect(stopped).toEqual(['web-1']);

    const c = await mountWithProps(ContainersPanel, { ...props });
    await c.write('j');
    await c.write('x');
    expect(c.frame()).toContain('将停止并强制删除容器 db-1？');
    await c.write('y');
    expect(removed).toEqual(['db-1']);
  });

  it('确认流：n/escape 取消不发动作；弹窗期间 j 不改选中（取消后重开弹窗核对目标未漂移）', async () => {
    const restarted: string[] = [];
    const removed: string[] = [];
    const props = {
      rows: ROWS,
      onRestart: (n: string) => restarted.push(n),
      onRemove: (n: string) => removed.push(n),
    };

    const a = await mountWithProps(ContainersPanel, { ...props });
    await a.write('r');
    await a.write('n');
    expect(a.frame()).not.toContain('确认重启容器');
    expect(restarted).toEqual([]);

    // 弹窗期间按 j（单向位移）不得改选中：取消后重开 x 弹窗，目标仍 web-1（漂移则变 db-1）
    const b = await mountWithProps(ContainersPanel, { ...props });
    await b.write('x');
    await b.write('j');
    await b.write('n'); // 取消
    expect(removed).toEqual([]);
    await b.write('x'); // 重新发起
    expect(b.frame()).toContain('将停止并强制删除容器 web-1？');
    await b.write('y');
    expect(removed).toEqual(['web-1']);

    const c = await mountWithProps(ContainersPanel, { ...props });
    await c.write('r');
    await c.write('\x1b'); // escape 取消
    expect(restarted).toEqual([]);
  });

  it('空列表显示（暂无容器）', async () => {
    const { frame } = await mountWithProps(ContainersPanel, { rows: [] });
    expect(frame()).toContain('（暂无容器）');
  });
});

// ---------- StatusPanel（CONTAINERS/HTTP/NGINX 聚合 + 单行错误降级） ----------

describe('tui/StatusPanel', () => {
  it('渲染聚合行：CONTAINERS/HTTP/NGINX 三列字段', async () => {
    const rows: HealthRowVm[] = [
      { name: 'proj-a', containers: '1/2 running', http: '200', nginx: '✓', error: undefined },
    ];
    const { frame } = await mountWithProps(StatusPanel, { rows });
    const out = frame();

    expect(out).toContain('4. Status 状态');
    for (const col of ['NAME', 'CONTAINERS', 'HTTP', 'NGINX']) expect(out).toContain(col);
    expect(out).toContain('proj-a');
    expect(out).toContain('1/2 running');
    expect(out).toContain('200');
    expect(out).toContain('✓');
  });

  it('单行错误降级：「检查失败」行 + 错误详情 + 其余行继续渲染', async () => {
    const rows: HealthRowVm[] = [
      { name: 'proj-a', containers: '1/1 running', http: '-', nginx: '-', error: undefined },
      {
        name: 'proj-b',
        containers: '检查失败',
        http: '-',
        nginx: '-',
        error: '项目健康检查失败: proj-b: docker 挂起',
      },
    ];
    const { frame } = await mountWithProps(StatusPanel, { rows });
    const out = frame();

    expect(out).toContain('检查失败');
    expect(out).toContain('项目健康检查失败: proj-b: docker 挂起');
    // 降级不中断：proj-a 行继续渲染
    expect(out).toContain('proj-a');
    expect(out).toContain('1/1 running');
  });

  it('f 发 refresh 事件；空列表显示（暂无项目）', async () => {
    let refreshed = 0;
    const a = await mountWithProps(StatusPanel, { rows: [], onRefresh: () => refreshed++ });
    expect(a.frame()).toContain('（暂无项目）');
    await a.write('f');
    expect(refreshed).toBe(1);
  });

  it('M3 递延 #4：只读列表接入 useListWindow 窗口化（键位面不动）——超容量截断渲染 + 未显示提示，无新增按键', async () => {
    const rows: HealthRowVm[] = Array.from({ length: 30 }, (_, i) => ({
      name: `proj-${String(i).padStart(2, '0')}`,
      containers: '-',
      http: '-',
      nginx: '-',
      error: undefined,
    }));
    const { frame, write } = await mountWithProps(StatusPanel, { rows });
    const out = frame();

    // 窗口化：前 LIST_VIEWPORT_ROWS 行渲染、窗口外不渲染（防无界行挤爆 80x24 布局）
    expect(out).toContain('proj-00');
    expect(out).toContain('proj-11');
    expect(out).not.toContain('proj-12');
    expect(out).toContain('行未显示');

    // 键位面不动：无 j/k 选中/滚动语义（写 j 不推进窗口），仅 f 刷新
    await write('j');
    expect(frame()).not.toContain('proj-12');
  });

  it('窗口容量按渲染行计：error 降级行含详情行计入容量，多项目同错不溢出 80x24', async () => {
    // 8 个同错项目 = 16 渲染行（行 + 降级详情行各 1），窗口容量 12 → 只渲染前 6 个项目的 12 行
    const rows: HealthRowVm[] = Array.from({ length: 8 }, (_, i) => ({
      name: `proj-${String(i).padStart(2, '0')}`,
      containers: '配置不可用',
      http: '-',
      nginx: '-',
      error: `项目配置不可用: proj-${String(i).padStart(2, '0')}: 读取 deploy.yaml 失败`,
    }));
    const { frame } = await mountWithProps(StatusPanel, { rows });
    const out = frame();

    // 前 6 个项目（行+详情 12 渲染行）完整渲染；第 7 个项目（行与详情）不得出现
    expect(out).toContain('proj-05');
    expect(out).not.toContain('proj-06');
    // 截断提示按渲染行报数：16 - 12 = 4 行未显示（修复前按条目数报 0，详情行撑爆 80x24）
    expect(out).toContain('↓ 4 行未显示（只读窗口）');
  });
});

// ---------- T4#4 递延：useLogs 上限 + OutputPanel 滚动/截断 ----------

describe('T4#4 递延项：日志上限与滚动', () => {
  beforeEach(() => {
    useLogs().clear();
  });

  it(`useLogs 环形截断 ${LOGS_LIMIT} 行：超出丢最旧、保最新`, () => {
    const { log, logs } = useLogs();
    for (let i = 0; i < LOGS_LIMIT + 50; i++) log('info', String(i));

    expect(logs.value).toHaveLength(LOGS_LIMIT);
    expect(logs.value[0]?.message).toBe('50');
    expect(logs.value[logs.value.length - 1]?.message).toBe(String(LOGS_LIMIT + 49));
  });

  it('OutputPanel g/G 滚动到顶/底（ScrollBox 视口截断 + 旧 TUI g/G 键位语义）', async () => {
    const logs: LogEntry[] = Array.from({ length: 60 }, (_, i) => ({
      time: '00:00:00',
      level: 'info',
      message: `日志行 ${String(i + 1).padStart(3, '0')}`,
    }));
    const { write, frame } = await mountWithProps(OutputPanel, { logs });

    // 初始跟随底部：只见尾部
    expect(frame()).toContain('日志行 060');
    expect(frame()).not.toContain('日志行 001');

    await write('g');
    expect(frame()).toContain('日志行 001');
    expect(frame()).not.toContain('日志行 060');

    await write('G');
    expect(frame()).toContain('日志行 060');
    expect(frame()).not.toContain('日志行 001');
  });

  it('OutputPanel ↑/↓ 逐行滚动', async () => {
    const logs: LogEntry[] = Array.from({ length: 60 }, (_, i) => ({
      time: '00:00:00',
      level: 'info',
      message: `日志行 ${String(i + 1).padStart(3, '0')}`,
    }));
    const { write, frame } = await mountWithProps(OutputPanel, { logs });

    await write('g');
    expect(frame()).toContain('日志行 001');
    await write('\x1b[B'); // ↓ 下移一行 → 顶行变 002
    await write('\x1b[B');
    await write('\x1b[B');
    expect(frame()).not.toContain('日志行 002');
    expect(frame()).toContain('日志行 004');

    await write('\x1b[A'); // ↑ 上移一行 → 顶行回 003
    expect(frame()).toContain('日志行 003');
  });
});
