import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { status } from '../../src/cli/commands/status';
import type { ExecResult, Runner } from '../../src/core/exec';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { AppConfig } from '../../src/types';

function ok(): ExecResult {
  return { code: 0, stdout: '', stderr: '' };
}

/** 临时项目目录（测试资源前缀 deploy-cli-test-），写入给定 deploy.yaml */
function tmpProject(yaml: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  writeFileSync(resolve(dir, 'deploy.yaml'), yaml, 'utf-8');
  return dir;
}

function configWith(...projects: { name: string; path: string }[]): AppConfig {
  return { servers: [], tunnels: [], projects: projects.map((p) => ({ ...p, deployDir: 'deploy' })) };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (l: string) => out.push(l), error: (l: string) => err.push(l) };
}

const passThroughRunner: Runner = async () => ok();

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

function container(name: string, state: 'running' | 'exited'): ContainerInfo {
  return {
    id: 'abc123',
    name,
    image: 'nginx:alpine',
    state,
    status: state === 'running' ? 'Up 2 minutes' : 'Exited (0) 5 minutes ago',
    ports: '',
  };
}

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

describe('cli/status', () => {
  it('表格列 CONTAINERS/HTTP/NGINX，无参列出全部注册项目；NGINX 列断言精确值（M2-T2 #11）', async () => {
    const { out, err, log, error } = capture();
    const dir = tmpProject(`name: deploy-cli-test
type: compose
composeFile: docker-compose.yml
`);
    const dir2 = tmpProject(`name: deploy-cli-test-2
type: static
root: /var/www/deploy-cli-test
`);

    const code = await status([], {
      log,
      error,
      load: () =>
        configWith(
          { name: 'deploy-cli-test', path: dir },
          { name: 'deploy-cli-test-2', path: dir2 },
        ),
      runner: passThroughRunner,
      docker: fakeDocker([
        container('deploy-cli-test-proj-deploy-cli-test-1', 'running'),
        container('deploy-cli-test-proj-deploy-cli-test-2', 'exited'),
      ]),
      nginx: { listSites: async () => ['deploy-cli-test'] },
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out[0]).toBe('NAME\tCONTAINERS\tHTTP\tNGINX');
    // 行值：running/total；static 无容器；无 healthUrl → HTTP '-'
    const row1 = out[1].split('\t');
    expect(row1[0]).toBe('deploy-cli-test');
    expect(row1[1]).toBe('1/2 running');
    expect(row1[2]).toBe('-');
    expect(row1[3]).toBe('✓'); // 精确断言（#11）：conf 在位
    const row2 = out[2].split('\t');
    expect(row2[0]).toBe('deploy-cli-test-2');
    expect(row2[1]).toBe('无容器');
    expect(row2[3]).toBe('✗'); // 精确断言（#11）：conf 不在位
  });

  it('NGINX 判定不可读 → 列显示 -（#11 精确断言：未知态）', async () => {
    const { out, log, error } = capture();
    const dir = tmpProject(`name: deploy-cli-test
type: static
root: /var/www/deploy-cli-test
`);

    await status(['deploy-cli-test'], {
      log,
      error,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      runner: passThroughRunner,
      docker: fakeDocker([]),
      nginx: {
        listSites: async () => {
          throw new Error('EACCES');
        },
      },
    });

    expect(out[1].split('\t')[3]).toBe('-');
  });

  it('单项目异常按行降级（M2-T2 #10）：标错行、继续后续项目', async () => {
    const { out, err, log, error } = capture();
    const dir = tmpProject(`name: boom
type: compose
composeFile: docker-compose.yml
`);
    const dir2 = tmpProject(`name: deploy-cli-test
type: static
root: /var/www/deploy-cli-test
`);
    const docker = fakeDocker([]);
    docker.listContainers = async (o) => {
      if (o?.name === 'boom') {
        throw new Error('命令失败: docker ps --filter name=boom --format {{json .}}（exit 1）: Cannot connect to the Docker daemon');
      }
      return [];
    };

    const code = await status([], {
      log,
      error,
      load: () => configWith({ name: 'boom', path: dir }, { name: 'deploy-cli-test', path: dir2 }),
      runner: passThroughRunner,
      docker,
      nginx: { listSites: async () => [] },
    });

    expect(code).toBe(0);
    // boom 行降级标注，后续项目照常输出
    const boomRow = out.find((l) => l.startsWith('boom\t'));
    expect(boomRow).toContain('检查失败');
    expect(out).toContain(`deploy-cli-test\t无容器\t-\t✗`);
    // 细节走 error sink
    expect(err.join('\n')).toContain('Cannot connect to the Docker daemon');
  });

  it('指定项目：healthUrl 探测成功 → HTTP 列 200', async () => {
    const server = await startHttpServer();
    try {
      const { out, err, log, error } = capture();
      const dir = tmpProject(`name: deploy-cli-test
type: image
image: nginx:alpine
healthUrl: ${server.url}
`);

      const code = await status(['deploy-cli-test'], {
        log,
        error,
        load: () => configWith({ name: 'deploy-cli-test', path: dir }),
        runner: passThroughRunner,
        docker: fakeDocker([container('deploy-cli-test-proj-deploy-cli-test-1', 'running')]),
      });

      expect(code).toBe(0);
      expect(err).toEqual([]);
      expect(out).toHaveLength(2);
      expect(out[0]).toBe('NAME\tCONTAINERS\tHTTP\tNGINX');
      expect(out[1]).toContain('\t200\t');
    } finally {
      await server.close();
    }
  });

  it('未注册项目 → 报错返回 1', async () => {
    const { err, log, error } = capture();

    const code = await status(['deploy-cli-test'], {
      log,
      error,
      load: () => ({ servers: [], tunnels: [], projects: [] }),
      runner: passThroughRunner,
      docker: fakeDocker([]),
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('未找到项目');
  });

  it('USAGE 写明退出码契约（R13 Minor 6）：退出码=命令成功，不反映健康；行级失败降级不影响退出码', async () => {
    const { out, log, error } = capture();

    const code = await status(['-h'], {
      log,
      error,
      load: () => ({ servers: [], tunnels: [], projects: [] }),
    });

    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('退出码');
    expect(text).toContain('不反映健康');
    expect(text).toContain('降级');
  });
});
