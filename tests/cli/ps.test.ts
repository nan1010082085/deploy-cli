import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

// T4#5：mkdtemp 目录统一登记清理（测试资源 deploy-cli-test- 前缀零残留）
const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length > 0) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
import { ps } from '../../src/cli/commands/ps';
import { logs } from '../../src/cli/commands/logs';
import { main } from '../../src/cli/index';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { ProjectConfig } from '../../src/types';
import type { ExecResult } from '../../src/core/exec';

interface Recorder {
  list?: { all?: boolean; name?: string };
  logs?: { idOrName: string; tail?: number; follow?: boolean };
}

/** fake DockerApi：记录调用、可注入返回值 */
function makeDocker(overrides: Partial<DockerApi> = {}) {
  const record: Recorder = {};
  const ok: ExecResult = { code: 0, stdout: '', stderr: '' };
  const docker: DockerApi = {
    listContainers: async (o) => {
      record.list = { all: o?.all, name: o?.name };
      return overrides.listContainers ? await overrides.listContainers(o) : [];
    },
    logs: async (idOrName, o) => {
      record.logs = { idOrName, tail: o?.tail, follow: o?.follow };
      return overrides.logs ? await overrides.logs(idOrName, o) : ok;
    },
    composeUp: async () => ok,
    composeDown: async () => ok,
    composeBuild: async () => ok,
    restart: async () => ok,
    stop: async () => ok,
    remove: async () => ok,
  };
  return { docker, record };
}

const TWO_CONTAINERS: ContainerInfo[] = [
  { id: 'a1', name: 'n1', image: 'img', state: 'running', status: 'Up 2 hours', ports: '0.0.0.0:80->80/tcp' },
  { id: 'a2', name: 'n2', image: 'img2', state: 'exited', status: 'Exited (0) 5 minutes ago', ports: '' },
];

const PROJECTS: ProjectConfig[] = [{ name: 'my-app', path: '/srv/my-app', deployDir: 'deploy' }];

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (l: string) => out.push(l), error: (l: string) => err.push(l) };
}

describe('cli/ps', () => {
  it('ps 输出 NAME\\tIMAGE\\tSTATE\\tPORTS 行', async () => {
    const { docker } = makeDocker({ listContainers: async () => TWO_CONTAINERS });
    const { out, err, log, error } = capture();

    const code = await ps([], { docker, log, error, projects: () => PROJECTS });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out[0]).toBe('NAME\tIMAGE\tSTATE\tPORTS');
    expect(out[1]).toBe('n1\timg\trunning\t0.0.0.0:80->80/tcp');
    expect(out[2]).toBe('n2\timg2\texited\t');
  });

  it('--project 精确名归属过滤：docker 子串预过滤 + containerBelongsToProject 后过滤（decoy 不误伤）', async () => {
    const { docker, record } = makeDocker({
      listContainers: async () => [
        { id: 'a1', name: 'my-app-1', image: 'img', state: 'running', status: 'Up 2 hours', ports: '' },
        // docker --filter name=my-app 子串命中，但非 my-app 项目容器，精确匹配须滤掉
        { id: 'a2', name: 'my-application-1', image: 'img2', state: 'running', status: 'Up 1 hour', ports: '' },
      ],
    });
    const { out, log, error } = capture();

    const code = await ps(['--project', 'my-app'], { docker, log, error, projects: () => PROJECTS });

    expect(code).toBe(0);
    expect(record.list).toEqual({ name: 'my-app' });
    expect(out).toEqual(['NAME\tIMAGE\tSTATE\tPORTS', 'my-app-1\timg\trunning\t']);
  });

  it('--project 未命中注册表时报错退出 1', async () => {
    const { docker, record } = makeDocker();
    const { err, log, error } = capture();

    const code = await ps(['--project', 'ghost'], { docker, log, error, projects: () => PROJECTS });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('ghost');
    expect(record.list).toBeUndefined();
  });

  it('注册表读取抛错（配置损坏）时干净报错退出 1，不裸崩', async () => {
    const { docker, record } = makeDocker();
    const { err, log, error } = capture();

    const code = await ps(['--project', 'my-app'], {
      docker,
      log,
      error,
      projects: () => {
        throw new Error('配置文件损坏（JSON 解析失败）: /root/.deploy-cli/config.json: Unexpected token');
      },
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('配置文件损坏');
    expect(record.list).toBeUndefined();
  });

  it('--all 参数透传', async () => {
    const { docker, record } = makeDocker();
    const { log, error } = capture();

    const code = await ps(['--all'], { docker, log, error, projects: () => PROJECTS });

    expect(code).toBe(0);
    expect(record.list).toEqual({ all: true });
  });

  it('--all 与 --project 同用：all/name 同时透传（M2-T2 #14 与 findProjectContainers 口径一致）', async () => {
    const { docker, record } = makeDocker({
      listContainers: async () => [
        { id: 'a1', name: 'my-app-1', image: 'img', state: 'exited', status: 'Exited (0)', ports: '' },
      ],
    });
    const { out, log, error } = capture();

    const code = await ps(['--all', '--project', 'my-app'], { docker, log, error, projects: () => PROJECTS });

    expect(code).toBe(0);
    expect(record.list).toEqual({ all: true, name: 'my-app' });
    expect(out).toEqual(['NAME\tIMAGE\tSTATE\tPORTS', 'my-app-1\timg\texited\t']);
  });

  it('R15① services 口径闭合：--project 只列声明服务容器（servicesOf 注入）', async () => {
    const { docker } = makeDocker({
      listContainers: async () => [
        { id: 'a1', name: 'my-app-web-1', image: 'img', state: 'running', status: 'Up', ports: '', labels: { 'com.docker.compose.service': 'web' } },
        { id: 'a2', name: 'my-app-db-1', image: 'img2', state: 'running', status: 'Up', ports: '', labels: { 'com.docker.compose.service': 'db' } },
      ],
    });
    const { out, log, error } = capture();

    const code = await ps(['--project', 'my-app'], {
      docker,
      log,
      error,
      projects: () => PROJECTS,
      servicesOf: () => ['web'],
    });

    expect(code).toBe(0);
    expect(out).toEqual(['NAME\tIMAGE\tSTATE\tPORTS', 'my-app-web-1\timg\trunning\t']);
  });

  it('R15① 默认 services 读取=项目 deploy.yaml；读不到降级不过滤（诊断不因坏配置拒列容器）', async () => {
    const dir = tmpDir();
    writeFileSync(resolve(dir, 'deploy.yaml'), 'name: my-app\ntype: compose\nservices: [web]\n', 'utf-8');
    const rows = [
      { id: 'a1', name: 'my-app-web-1', image: 'img', state: 'running', status: 'Up', ports: '', labels: { 'com.docker.compose.service': 'web' } },
      { id: 'a2', name: 'my-app-db-1', image: 'img2', state: 'running', status: 'Up', ports: '', labels: { 'com.docker.compose.service': 'db' } },
    ];
    const { docker } = makeDocker({ listContainers: async () => rows });
    const { out, log, error } = capture();

    const code = await ps(['--project', 'my-app'], {
      docker,
      log,
      error,
      projects: () => [{ name: 'my-app', path: dir, deployDir: 'deploy' }],
    });
    expect(code).toBe(0);
    expect(out).toEqual(['NAME\tIMAGE\tSTATE\tPORTS', 'my-app-web-1\timg\trunning\t']);

    // 项目目录无 deploy.yaml（读不到 services）→ 降级不过滤，照旧列全部归属容器
    const emptyDir = tmpDir();
    const { docker: dockerAll } = makeDocker({ listContainers: async () => rows });
    const cap2 = capture();
    const codeAll = await ps(['--project', 'my-app'], {
      docker: dockerAll,
      log: cap2.log,
      error: cap2.error,
      projects: () => [{ name: 'my-app', path: emptyDir, deployDir: 'deploy' }],
    });
    expect(codeAll).toBe(0);
    expect(cap2.out).toEqual(['NAME\tIMAGE\tSTATE\tPORTS', 'my-app-web-1\timg\trunning\t', 'my-app-db-1\timg2\trunning\t']);
  });

  it('ps 失败信息含命令原文与 stderr 摘要', async () => {
    const { docker } = makeDocker({
      listContainers: async () => {
        throw new Error('命令失败: docker ps --format {{json .}}（exit 1）: Cannot connect to the Docker daemon');
      },
    });
    const { err, log, error } = capture();

    const code = await ps([], { docker, log, error, projects: () => PROJECTS });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('docker ps');
    expect(err.join('\n')).toContain('Cannot connect to the Docker daemon');
  });
});

describe('cli/logs', () => {
  it('logs <name> 行输出到 stdout', async () => {
    const { docker } = makeDocker({
      logs: async (_n, o) => {
        o?.onLine?.('日志行 1');
        o?.onLine?.('日志行 2');
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    const { out, err, log, error } = capture();

    const code = await logs(['web'], { docker, log, error });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toEqual(['日志行 1', '日志行 2']);
  });

  it('--tail N/--follow 解析透传', async () => {
    const { docker, record } = makeDocker();
    const { log, error } = capture();

    const code = await logs(['web', '--tail', '5', '--follow'], { docker, log, error });

    expect(code).toBe(0);
    expect(record.logs).toEqual({ idOrName: 'web', tail: 5, follow: true });
  });

  it('缺容器名时报用法错误', async () => {
    const { docker } = makeDocker();
    const { err, log, error } = capture();

    const code = await logs([], { docker, log, error });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('用法');
  });

  it('失败信息含命令原文与 stderr 摘要', async () => {
    const { docker } = makeDocker({
      logs: async () => ({ code: 1, stdout: '', stderr: 'Error: No such container: web' }),
    });
    const { err, log, error } = capture();

    const code = await logs(['web', '--tail', '5'], { docker, log, error });

    expect(code).toBe(1);
    const message = err.join('\n');
    expect(message).toContain('docker logs --tail 5 web');
    expect(message).toContain('No such container: web');
  });

  it('stream 标签路由：stderr 行进 error sink，stdout 行进 log（M2-T2 #3）', async () => {
    const { docker } = makeDocker({
      logs: async (_n, o) => {
        o?.onLine?.('容器 stdout 行', 'stdout');
        o?.onLine?.('容器 stderr 行', 'stderr');
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    const { out, err, log, error } = capture();

    const code = await logs(['web'], { docker, log, error });

    expect(code).toBe(0);
    expect(out).toEqual(['容器 stdout 行']);
    expect(err).toEqual(['容器 stderr 行']);
  });
});

describe('cli/index 注册', () => {
  it('help 用法含 ps/logs 子命令', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await main(['help']);
    const output = spy.mock.calls.map((call) => String(call[0])).join('\n');
    spy.mockRestore();

    expect(code).toBe(0);
    expect(output).toContain('deploy-cli ps');
    expect(output).toContain('deploy-cli logs');
  });
});
