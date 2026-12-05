import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  checkProjectHealth,
  containerBelongsToProject,
  findProjectContainers,
  httpProbe,
} from '../../src/core/health';
import type { ExecResult, Runner } from '../../src/core/exec';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { DeployYaml } from '../../src/core/types';

function ok(): ExecResult {
  return { code: 0, stdout: '', stderr: '' };
}

function runningContainer(name: string, state = 'running', labels?: Record<string, string>): ContainerInfo {
  return {
    id: 'abc123',
    name,
    image: 'nginx:alpine',
    state,
    status: state === 'running' ? 'Up 2 minutes' : 'Exited (0) 5 minutes ago',
    ports: '127.0.0.1:18080->80/tcp',
    ...(labels ? { labels } : {}),
  };
}

// T3#1 注：fakeDocker 忽略入参 name 预过滤（真实 docker 是 --filter name= 子串预过滤，
// 归属判定全靠 containerBelongsToProject 后过滤）——勿误读为 name 过滤在此生效；
// 用例需模拟预过滤时自行按 name 收窄返回集。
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

  it('nginxPresent 可注入判定（M2-T2 #11：status NGINX 列精确断言的测试接缝）', async () => {
    const project: DeployYaml = { name: 'deploy-cli-test', type: 'static', root: '/var/www' };
    const base = { docker: fakeDocker([]), runner: passThroughRunner };

    const hit = await checkProjectHealth(project, {
      ...base,
      nginx: { listSites: async () => ['deploy-cli-test'] },
    });
    expect(hit.nginxPresent).toBe(true);

    const miss = await checkProjectHealth(project, {
      ...base,
      nginx: { listSites: async () => ['other'] },
    });
    expect(miss.nginxPresent).toBe(false);

    const unknown = await checkProjectHealth(project, {
      ...base,
      nginx: {
        listSites: async () => {
          throw new Error('EACCES: nginx 目录不可读');
        },
      },
    });
    expect(unknown.nginxPresent).toBeUndefined();
  });
});

describe('core/health findProjectContainers all 语义（M2-T2 #14）', () => {
  function recordingDocker(): { docker: DockerApi; calls: Array<{ all?: boolean; name?: string }> } {
    const calls: Array<{ all?: boolean; name?: string }> = [];
    const docker: DockerApi = {
      async listContainers(o) {
        calls.push({ all: o?.all, name: o?.name });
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
    };
    return { docker, calls };
  }

  it('缺省含已停止（all:true，行为不变）；显式 all:false 与 ps 口径一致只查运行中', async () => {
    const { docker, calls } = recordingDocker();

    await findProjectContainers(docker, 'my-app');
    await findProjectContainers(docker, 'my-app', { all: true });
    await findProjectContainers(docker, 'my-app', { all: false });

    expect(calls).toEqual([
      { all: true, name: 'my-app' },
      { all: true, name: 'my-app' },
      { all: undefined, name: 'my-app' },
    ]);
  });

  it('归属过滤不受 all 影响（精确名后过滤照常）', async () => {
    const { docker, calls } = recordingDocker();
    docker.listContainers = async (o) => {
      calls.push({ all: o?.all, name: o?.name });
      return [
        {
          id: 'a1',
          name: 'my-app-1',
          image: 'img',
          state: 'running',
          status: 'Up',
          ports: '',
        },
        {
          id: 'a2',
          name: 'my-application-1',
          image: 'img',
          state: 'running',
          status: 'Up',
          ports: '',
        },
      ];
    };

    const containers = await findProjectContainers(docker, 'my-app', { all: false });

    expect(containers.map((c) => c.name)).toEqual(['my-app-1']);
  });
});

describe('core/health 容器归属 label 化（M2-T3）', () => {
  it('label 优先：deploy-cli.project label 即归属真相，名称段匹配不得翻盘', () => {
    const labels = { 'deploy-cli.project': 'app' };
    expect(containerBelongsToProject('whatever-1', 'app', labels)).toBe(true);
    expect(containerBelongsToProject('app', 'app', labels)).toBe(true);
    expect(containerBelongsToProject('other-app-1', 'app', labels)).toBe(true);
  });

  it('label 优先：label 指名他属 → 不归属（同名段碰撞根治：happy-app-1 vs app）', () => {
    // happy-app 的容器 happy-app-1：无 label 时段匹配会撞上项目 app；label 判归属后不再误配
    const labels = { 'deploy-cli.project': 'happy-app' };
    expect(containerBelongsToProject('happy-app-1', 'happy-app', labels)).toBe(true);
    expect(containerBelongsToProject('happy-app-1', 'app', labels)).toBe(false);
  });

  it('无归属 label 回退精确名后过滤（历史兼容：compose <前缀>-<服务名>-<序号> 段匹配照旧）', () => {
    expect(containerBelongsToProject('my-app-web-1', 'my-app', undefined)).toBe(true);
    expect(containerBelongsToProject('my-app-web-1', 'my-app', {})).toBe(true);
    // 其他 label（如 compose 自动标注）视同无归属 label，照常回退名称匹配
    expect(containerBelongsToProject('my-app-web-1', 'my-app', { 'com.docker.compose.service': 'web' })).toBe(true);
    expect(containerBelongsToProject('my-application-1', 'my-app', undefined)).toBe(false);
  });

  it('findProjectContainers 归属过滤改走 label 优先（labels 透传）', async () => {
    const docker = fakeDocker([
      runningContainer('happy-app-1', 'running', { 'deploy-cli.project': 'happy-app' }),
      runningContainer('app-x-1', 'running', { 'deploy-cli.project': 'happy-app' }),
    ]);
    const hit = await findProjectContainers(docker, 'happy-app');
    expect(hit.map((c) => c.name)).toEqual(['happy-app-1', 'app-x-1']);
    const miss = await findProjectContainers(docker, 'app');
    expect(miss.map((c) => c.name)).toEqual([]);
  });
});

describe('core/health services 过滤（R14/F10：com.docker.compose.service 口径）', () => {
  const three = () =>
    fakeDocker([
      runningContainer('my-app-web-1', 'running', {
        'deploy-cli.project': 'my-app',
        'com.docker.compose.service': 'web',
      }),
      runningContainer('my-app-db-1', 'running', {
        'deploy-cli.project': 'my-app',
        'com.docker.compose.service': 'db',
      }),
      runningContainer('my-app-lone-1', 'running', { 'deploy-cli.project': 'my-app' }),
    ]);

  it('findProjectContainers 按 services 过滤；缺省/空=全部，非空只留命中服务', async () => {
    const docker = three();
    const all = await findProjectContainers(docker, 'my-app');
    expect(all.map((c) => c.name)).toEqual(['my-app-web-1', 'my-app-db-1', 'my-app-lone-1']);
    const empty = await findProjectContainers(docker, 'my-app', { services: [] });
    expect(empty.map((c) => c.name)).toEqual(['my-app-web-1', 'my-app-db-1', 'my-app-lone-1']);
    const web = await findProjectContainers(docker, 'my-app', { services: ['web'] });
    expect(web.map((c) => c.name)).toEqual(['my-app-web-1']);
    const multi = await findProjectContainers(docker, 'my-app', { services: ['web', 'db'] });
    expect(multi.map((c) => c.name)).toEqual(['my-app-web-1', 'my-app-db-1']);
  });

  it('checkProjectHealth 透传 project.services 到容器过滤（状态面板只看声明服务）', async () => {
    const project: DeployYaml = {
      name: 'my-app',
      type: 'compose',
      composeFile: 'docker-compose.yml',
      services: ['web'],
    };
    const health = await checkProjectHealth(project, {
      docker: three(),
      runner: passThroughRunner,
      nginx: { listSites: async () => [] },
    });
    expect(health.containers.map((c) => c.name)).toEqual(['my-app-web-1']);
  });
});
