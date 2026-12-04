import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  checkProjectHealth,
  containerBelongsToProject,
  httpProbe,
} from '../../src/core/health';
import type { ExecResult, Runner } from '../../src/core/exec';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { DeployYaml } from '../../src/core/types';

function ok(): ExecResult {
  return { code: 0, stdout: '', stderr: '' };
}

function runningContainer(name: string, state = 'running'): ContainerInfo {
  return {
    id: 'abc123',
    name,
    image: 'nginx:alpine',
    state,
    status: state === 'running' ? 'Up 2 minutes' : 'Exited (0) 5 minutes ago',
    ports: '127.0.0.1:18080->80/tcp',
  };
}

function fakeDocker(containers: ContainerInfo[]): DockerApi {
  return {
    async listContainers() {
      return containers;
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
  };
}

const passThroughRunner: Runner = async () => ok();

/** 本地临时 http 服务（200 ok） */
async function startHttpServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** 取一个已关闭端口的 url（连接必被拒绝） */
async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((r) => server.close(() => r()));
  return `http://127.0.0.1:${port}/`;
}

describe('core/health httpProbe', () => {
  it('httpProbe 200 → ok:true, status:200', async () => {
    const server = await startHttpServer();
    try {
      const probe = await httpProbe(server.url);
      expect(probe).toEqual({ ok: true, status: 200 });
    } finally {
      await server.close();
    }
  });

  it('连接拒绝 → ok:false，error 含 ECONNREFUSED', async () => {
    const probe = await httpProbe(await closedPortUrl());
    expect(probe.ok).toBe(false);
    expect(probe.error).toContain('ECONNREFUSED');
  });

  it('挂起服务 + 1s 超时 → ok:false，error 含 timeout', async () => {
    // 收到请求但永不响应
    const server = createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const probe = await httpProbe(`http://127.0.0.1:${port}/`, 1000);
      expect(probe.ok).toBe(false);
      expect(probe.error?.toLowerCase()).toContain('timeout');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('core/health containerBelongsToProject（精确名后过滤）', () => {
  it('compose 容器名 <前缀>-<服务名>-<序号> 归属项目', () => {
    expect(containerBelongsToProject('deploy-cli-test-proj-deploy-cli-test-1', 'deploy-cli-test')).toBe(true);
    expect(containerBelongsToProject('deploy-cli-test', 'deploy-cli-test')).toBe(true);
    expect(containerBelongsToProject('proj-deploy-cli-test-2-1', 'deploy-cli-test-2')).toBe(true);
    expect(containerBelongsToProject('deploy-cli-test-2', 'deploy-cli-test-2')).toBe(true);
  });

  it('纯子串命中不归属（docker --filter name= 会误伤）', () => {
    expect(containerBelongsToProject('mydeploy-cli-tests-1', 'deploy-cli-test')).toBe(false);
    expect(containerBelongsToProject('deploy-cli-testapp-1', 'deploy-cli-test')).toBe(false);
    expect(containerBelongsToProject('other-web-1', 'deploy-cli-test')).toBe(false);
    expect(containerBelongsToProject('myapp-1', 'app')).toBe(false);
    expect(containerBelongsToProject('application-1', 'app')).toBe(false);
  });

  it('compose 副本号不参与名字匹配（<服务名>-<序号> 不误配 <名字>-<序号> 项目）', () => {
    // `deploy-cli-test` 服务的 2 号副本 ≠ 名为 `deploy-cli-test-2` 的项目
    expect(containerBelongsToProject('deploy-cli-test-proj-deploy-cli-test-2', 'deploy-cli-test-2')).toBe(false);
  });
});

describe('core/health checkProjectHealth', () => {
  it('聚合项目容器（含已停止、精确名后过滤）与 http 探测', async () => {
    const server = await startHttpServer();
    try {
      const project: DeployYaml = {
        name: 'deploy-cli-test',
        type: 'image',
        image: 'nginx:alpine',
        healthUrl: server.url,
      };
      const docker = fakeDocker([
        runningContainer('deploy-cli-test-proj-deploy-cli-test-1'),
        runningContainer('deploy-cli-test-proj-deploy-cli-test-2', 'exited'),
        runningContainer('deploy-cli-testapp-1'), // 子串误伤样例，应被过滤
      ]);

      const health = await checkProjectHealth(project, { docker, runner: passThroughRunner });

      expect(health.name).toBe('deploy-cli-test');
      expect(health.containers.map((c) => c.name)).toEqual([
        'deploy-cli-test-proj-deploy-cli-test-1',
        'deploy-cli-test-proj-deploy-cli-test-2',
      ]);
      expect(health.http).toEqual({ ok: true, status: 200 });
    } finally {
      await server.close();
    }
  });

  it('无 healthUrl 时 http 为 undefined；nginx 目录缺失不抛（nginxPresent 为布尔或 undefined）', async () => {
    const project: DeployYaml = {
      name: 'deploy-cli-test',
      type: 'compose',
      composeFile: 'docker-compose.yml',
    };
    const health = await checkProjectHealth(project, {
      docker: fakeDocker([]),
      runner: passThroughRunner,
    });

    expect(health.http).toBeUndefined();
    expect(health.containers).toEqual([]);
    expect([true, false, undefined]).toContain(health.nginxPresent);
  });
});
