import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { parse as parseYaml } from 'yaml';
import { runDeploy, type DeployEvent } from '../../src/core/deploy';
import { COMPOSE_MARKER } from '../../src/core/project';
import type { ExecOptions, ExecResult, Runner } from '../../src/core/exec';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { NginxApi, NginxSiteSpec } from '../../src/core/nginx';
import type { DeployYaml } from '../../src/core/types';

/** 临时项目目录（测试资源前缀 deploy-cli-test-） */
function tmpDir(): string {
  return mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
}

function ok(): ExecResult {
  return { code: 0, stdout: '', stderr: '' };
}

/** fake Runner：记录 (cmd,args) 调用；failures 键为完整命令串或 cmd 本体，命中返回指定结果 */
function fakeRunner(failures: Record<string, ExecResult> = {}) {
  const calls: { cmd: string; args: string[] }[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    return failures[[cmd, ...args].join(' ')] ?? failures[cmd] ?? ok();
  };
  return { runner, calls };
}

/** fake DockerApi：记录调用，可配置容器列表与 composeBuild 返回码 */
function fakeDocker(opts: {
  containers?: ContainerInfo[];
  composeBuildResult?: ExecResult;
  composeUpResult?: ExecResult;
} = {}) {
  const composeUp: { cwd: string; composeFile: string }[] = [];
  const composeBuild: string[] = [];
  let listContainersCalls = 0;
  const docker: DockerApi = {
    async listContainers() {
      listContainersCalls++;
      return opts.containers ?? [];
    },
    async logs() {
      return ok();
    },
    async composeUp(cwd, composeFile) {
      composeUp.push({ cwd, composeFile });
      return opts.composeUpResult ?? ok();
    },
    async composeDown() {
      return ok();
    },
    async composeBuild(_cwd, composeFile) {
      composeBuild.push(composeFile);
      return opts.composeBuildResult ?? ok();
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
  return {
    docker,
    composeUp,
    composeBuild,
    get listContainersCalls() {
      return listContainersCalls;
    },
  };
}

/** fake NginxApi：记录 applySite 调用 */
function fakeNginx() {
  const applied: NginxSiteSpec[] = [];
  const nginx: NginxApi = {
    async applySite(spec) {
      applied.push(spec);
    },
    async removeSite() {},
    async listSites() {
      return [];
    },
    async requestCert(domain) {
      return {
        tool: 'acme.sh',
        certPath: `/root/.acme.sh/${domain}/fullchain.cer`,
        keyPath: `/root/.acme.sh/${domain}/${domain}.key`,
      };
    },
  };
  return { nginx, applied };
}

function runningContainer(name: string): ContainerInfo {
  return {
    id: 'abc123',
    name,
    image: 'nginx:alpine',
    state: 'running',
    status: 'Up 2 minutes',
    ports: '127.0.0.1:18080->80/tcp',
  };
}

/** 本地临时 http 服务，返回可访问 url 与关闭句柄 */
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

function collectEvents(): { events: DeployEvent[]; onEvent: (e: DeployEvent) => void; pairs: () => string[] } {
  const events: DeployEvent[] = [];
  return {
    events,
    onEvent: (e) => events.push(e),
    pairs: () => events.map((e) => `${e.step}/${e.status}`),
  };
}

const COMPOSE_PROJECT: DeployYaml = {
  name: 'deploy-cli-test',
  type: 'compose',
  composeFile: 'docker-compose.yml',
  nginx: { domain: 'deploy-cli-test.pyflow.icu', upstream: '127.0.0.1:18080', ssl: 'none' },
  deploy: { update: 'git-pull', pre: ['echo pre1', 'echo pre2'] },
  healthUrl: 'http://127.0.0.1:1/', // 默认指向必拒端口；成功用例用真实临时服务覆盖
};

describe('core/deploy runDeploy 成功流', () => {
  it('成功流完整事件序：update(git pull)→pre→build→up→nginx→health 各有 start/ok，result.ok===true', async () => {
    const cwd = tmpDir();
    const server = await startHttpServer();
    try {
      const project: DeployYaml = { ...COMPOSE_PROJECT, healthUrl: server.url };
      const { runner, calls } = fakeRunner();
      const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
      const ngx = fakeNginx();
      const { events, onEvent, pairs } = collectEvents();

      const result = await runDeploy(project, {
        cwd,
        onEvent,
        runner,
        docker: dock.docker,
        nginx: ngx.nginx,
      });

      expect(result).toEqual({ ok: true });
      expect(pairs()).toEqual([
        'update/start',
        'update/ok',
        'pre/start',
        'pre/ok',
        'build/start',
        'build/ok',
        'up/start',
        'up/ok',
        'nginx/start',
        'nginx/ok',
        'health/start',
        'health/ok',
      ]);
      // update 步 = git -C <cwd> pull
      expect(calls).toContainEqual({ cmd: 'git', args: ['-C', cwd, 'pull'] });
      // pre 钩子逐条 bash -c
      expect(calls.filter((c) => c.cmd === 'bash').map((c) => c.args)).toEqual([
        ['-c', 'echo pre1'],
        ['-c', 'echo pre2'],
      ]);
      // compose 型 build = docker compose build（fake 内记录），up = composeUp
      expect(dock.composeBuild).toEqual(['docker-compose.yml']);
      expect(dock.composeUp).toEqual([{ cwd, composeFile: 'docker-compose.yml' }]);
      // nginx 步组 NginxSiteSpec（slug=项目 name）调 applySite
      expect(ngx.applied).toEqual([
        {
          slug: 'deploy-cli-test',
          serverName: 'deploy-cli-test.pyflow.icu',
          ssl: 'none',
          upstream: '127.0.0.1:18080',
        },
      ]);
      // health 步探测了 healthUrl 并查了容器
      expect(dock.listContainersCalls).toBe(1);
      expect(events.every((e) => e.status !== 'fail')).toBe(true);
    } finally {
      await server.close();
    }
  });
});

describe('core/deploy 失败即停', () => {
  it('build 失败即停：failedStep=build、up/nginx/health 未调用、事件含 build fail', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      healthUrl: await closedPortUrl(),
    };
    const { runner } = fakeRunner();
    const dock = fakeDocker({
      composeBuildResult: { code: 1, stdout: '', stderr: 'cannot build image' },
    });
    const ngx = fakeNginx();
    const { events, onEvent, pairs } = collectEvents();

    const result = await runDeploy(project, {
      cwd,
      onEvent,
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(result.ok).toBe(false);
    expect(result.failedStep).toBe('build');
    expect(pairs()).toEqual(['update/start', 'update/ok', 'pre/start', 'pre/ok', 'build/start', 'build/fail']);
    // up/nginx/health 绝不执行
    expect(dock.composeUp).toEqual([]);
    expect(ngx.applied).toEqual([]);
    expect(dock.listContainersCalls).toBe(0);
    // fail 事件带失败信息（命令原文 + stderr 摘要）
    const fail = events.find((e) => e.status === 'fail');
    expect(fail?.line).toContain('docker compose -f docker-compose.yml build');
    expect(fail?.line).toContain('cannot build image');
  });

  it('healthUrl 探测失败 → ok:false, failedStep:health（容器仍在，仅流水线判失败）', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      deploy: { update: 'none' },
      healthUrl: await closedPortUrl(),
    };
    const { runner } = fakeRunner();
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
    const ngx = fakeNginx();
    const { onEvent, pairs } = collectEvents();

    const result = await runDeploy(project, {
      cwd,
      onEvent,
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(result.ok).toBe(false);
    expect(result.failedStep).toBe('health');
    expect(pairs()).toContain('health/start');
    expect(pairs()).toContain('health/fail');
    // 容器仍在：up 与 nginx 都已正常完成
    expect(dock.composeUp).toHaveLength(1);
    expect(ngx.applied).toHaveLength(1);
  });
});

describe('core/deploy 步骤跳过口径', () => {
  it("update:'none' 跳过 update（不跑 git）", async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      deploy: { update: 'none' },
      healthUrl: await closedPortUrl(),
    };
    const { runner, calls } = fakeRunner();
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
    const ngx = fakeNginx();
    const { onEvent, pairs } = collectEvents();

    await runDeploy(project, { cwd, onEvent, runner, docker: dock.docker, nginx: ngx.nginx });

    expect(pairs()).not.toContain('update/start');
    expect(calls.some((c) => c.cmd === 'git')).toBe(false);
  });

  it('无 deploy 段（update 缺省）同样跳过 update', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      name: 'deploy-cli-test',
      type: 'compose',
      composeFile: 'docker-compose.yml',
    };
    const { runner, calls } = fakeRunner();
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
    const { onEvent, pairs } = collectEvents();

    await runDeploy(project, { cwd, onEvent, runner, docker: dock.docker, nginx: fakeNginx().nginx });

    expect(pairs()).not.toContain('update/start');
    expect(calls.some((c) => c.cmd === 'git')).toBe(false);
  });

  it('static 型跳过 build/up（自定义 build 命令也不跑），但发 warn 提示改用 pre 钩子（M2-T2 #12）', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      name: 'deploy-cli-test',
      type: 'static',
      root: '/var/www/deploy-cli-test',
      nginx: { domain: 'deploy-cli-test.pyflow.icu', ssl: 'none' },
      deploy: { update: 'none', build: 'npm run build' },
    };
    const { runner, calls } = fakeRunner();
    const dock = fakeDocker();
    const ngx = fakeNginx();
    const { onEvent, pairs, events } = collectEvents();

    const result = await runDeploy(project, {
      cwd,
      onEvent,
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(result).toEqual({ ok: true });
    expect(pairs()).toEqual(['build/warn', 'nginx/start', 'nginx/ok']);
    const warn = events.find((e) => e.status === 'warn');
    expect(warn?.step).toBe('build');
    expect(warn?.line).toContain('deploy.build');
    expect(warn?.line).toContain('pre');
    expect(dock.composeBuild).toEqual([]);
    expect(dock.composeUp).toEqual([]);
    expect(calls.some((c) => c.cmd === 'bash')).toBe(false);
    // static 型 nginx 用 root 直出
    expect(ngx.applied).toEqual([
      { slug: 'deploy-cli-test', serverName: 'deploy-cli-test.pyflow.icu', ssl: 'none', root: '/var/www/deploy-cli-test' },
    ]);
  });

  it('static 型无自定义 build 不发 warn（#12 仅在静默忽略发生时提示）', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      name: 'deploy-cli-test',
      type: 'static',
      root: '/var/www/deploy-cli-test',
      nginx: { domain: 'deploy-cli-test.pyflow.icu', ssl: 'none' },
      deploy: { update: 'none' },
    };
    const { onEvent, pairs } = collectEvents();

    const result = await runDeploy(project, {
      cwd,
      onEvent,
      runner: fakeRunner().runner,
      docker: fakeDocker().docker,
      nginx: fakeNginx().nginx,
    });

    expect(result).toEqual({ ok: true });
    expect(pairs()).toEqual(['nginx/start', 'nginx/ok']);
  });

  it('applyNginx:false 跳过 nginx（applySite 不调用）', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      deploy: { update: 'none' },
      healthUrl: await closedPortUrl(),
    };
    const { runner } = fakeRunner();
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
    const ngx = fakeNginx();
    const { onEvent, pairs } = collectEvents();

    await runDeploy(project, {
      cwd,
      onEvent,
      applyNginx: false,
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(pairs()).not.toContain('nginx/start');
    expect(ngx.applied).toEqual([]);
  });

  it('无 nginx 配置跳过 nginx', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      name: 'deploy-cli-test',
      type: 'compose',
      composeFile: 'docker-compose.yml',
      deploy: { update: 'none' },
    };
    const { runner } = fakeRunner();
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
    const ngx = fakeNginx();
    const { onEvent, pairs } = collectEvents();

    await runDeploy(project, { cwd, onEvent, runner, docker: dock.docker, nginx: ngx.nginx });

    expect(pairs()).not.toContain('nginx/start');
    expect(ngx.applied).toEqual([]);
  });
});

describe('core/deploy update 失败提示', () => {
  it('git pull 失败 → failedStep:update，fail 信息含命令原文与提示改 update: none', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      healthUrl: await closedPortUrl(),
    };
    const { runner } = fakeRunner({
      git: { code: 128, stdout: '', stderr: 'fatal: not a git repository' },
    });
    const dock = fakeDocker();
    const ngx = fakeNginx();
    const { events, onEvent } = collectEvents();

    const result = await runDeploy(project, {
      cwd,
      onEvent,
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(result).toEqual({ ok: false, failedStep: 'update' });
    const fail = events.find((e) => e.status === 'fail');
    expect(fail?.step).toBe('update');
    expect(fail?.line).toContain('git');
    expect(fail?.line).toContain('not a git repository');
    expect(fail?.line).toContain('update: none');
  });
});

describe('core/deploy image 型', () => {
  it('image 型先 generateCompose 落盘 docker-compose.yml 再 composeUp；无自定义 build 跳过 build', async () => {
    const cwd = tmpDir();
    const server = await startHttpServer();
    try {
      const project: DeployYaml = {
        name: 'deploy-cli-test',
        type: 'image',
        image: 'nginx:alpine',
        ports: ['127.0.0.1:18080:80'],
        env: { FOO: 'bar' },
        nginx: { domain: 'deploy-cli-test.pyflow.icu', upstream: '127.0.0.1:18080', ssl: 'none' },
        deploy: { update: 'none' },
        healthUrl: server.url,
      };
      const { runner } = fakeRunner();
      const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-proj-deploy-cli-test-1')] });
      const ngx = fakeNginx();
      const { onEvent, pairs } = collectEvents();

      const result = await runDeploy(project, {
        cwd,
        onEvent,
        runner,
        docker: dock.docker,
        nginx: ngx.nginx,
      });

      expect(result).toEqual({ ok: true });
      expect(pairs()).toEqual([
        'up/start',
        'up/ok',
        'nginx/start',
        'nginx/ok',
        'health/start',
        'health/ok',
      ]);
      expect(dock.composeBuild).toEqual([]);
      // docker-compose.yml 已落盘且内容由 deploy.yaml 生成（environment 键）
      const composePath = resolve(cwd, 'docker-compose.yml');
      expect(existsSync(composePath)).toBe(true);
      const parsed = parseYaml(readFileSync(composePath, 'utf-8')) as {
        services: Record<string, { image: string; ports: string[]; environment: Record<string, string> }>;
      };
      expect(parsed.services['deploy-cli-test']?.image).toBe('nginx:alpine');
      expect(parsed.services['deploy-cli-test']?.ports).toEqual(['127.0.0.1:18080:80']);
      expect(parsed.services['deploy-cli-test']?.environment).toEqual({ FOO: 'bar' });
      expect(dock.composeUp).toEqual([{ cwd, composeFile: 'docker-compose.yml' }]);
    } finally {
      await server.close();
    }
  });
});

describe('core/deploy post 钩子（R10）', () => {
  it('post 钩子在 health 之后逐条 bash -c 执行，事件为 post/start+post/ok', async () => {
    const cwd = tmpDir();
    const server = await startHttpServer();
    try {
      const project: DeployYaml = {
        ...COMPOSE_PROJECT,
        deploy: { update: 'none', pre: ['echo pre1', 'echo pre2'], post: ['echo post1', 'echo post2'] },
        healthUrl: server.url,
      };
      const { runner, calls } = fakeRunner();
      const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
      const ngx = fakeNginx();
      const { onEvent, pairs } = collectEvents();

      const result = await runDeploy(project, {
        cwd,
        onEvent,
        runner,
        docker: dock.docker,
        nginx: ngx.nginx,
      });

      expect(result).toEqual({ ok: true });
      expect(pairs()).toEqual([
        'pre/start',
        'pre/ok',
        'build/start',
        'build/ok',
        'up/start',
        'up/ok',
        'nginx/start',
        'nginx/ok',
        'health/start',
        'health/ok',
        'post/start',
        'post/ok',
      ]);
      expect(calls.filter((c) => c.cmd === 'bash').map((c) => c.args)).toEqual([
        ['-c', 'echo pre1'],
        ['-c', 'echo pre2'],
        ['-c', 'echo post1'],
        ['-c', 'echo post2'],
      ]);
    } finally {
      await server.close();
    }
  });

  it('post 钩子失败 → failedStep:post、ok:false、事件含 post fail', async () => {
    const cwd = tmpDir();
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      deploy: { update: 'none', post: ['echo post1', 'false'] },
    };
    const { runner } = fakeRunner({
      'bash -c false': { code: 1, stdout: '', stderr: 'hook exploded' },
    });
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-web-1')] });
    const ngx = fakeNginx();
    const { events, onEvent, pairs } = collectEvents();

    const server = await startHttpServer();
    try {
      const result = await runDeploy(
        { ...project, healthUrl: server.url },
        { cwd, onEvent, runner, docker: dock.docker, nginx: ngx.nginx },
      );

      expect(result.ok).toBe(false);
      expect(result.failedStep).toBe('post');
      expect(pairs()).toContain('post/start');
      expect(pairs()).toContain('post/fail');
      expect(pairs()).not.toContain('post/ok');
      const fail = events.find((e) => e.step === 'post' && e.status === 'fail');
      expect(fail?.line).toContain('false');
      expect(fail?.line).toContain('hook exploded');
    } finally {
      await server.close();
    }
  });
});

describe('core/deploy image 型覆盖护栏（终审 M1）', () => {
  const IMAGE_PROJECT: DeployYaml = {
    name: 'deploy-cli-test',
    type: 'image',
    image: 'nginx:alpine',
    deploy: { update: 'none' },
  };

  it('既有 docker-compose.yml 无 marker 头 → 拒绝覆盖：failedStep:up、文件不被动、composeUp 不调用', async () => {
    const cwd = tmpDir();
    const handmade = 'services:\n  handmade:\n    image: alpine\n';
    writeFileSync(resolve(cwd, 'docker-compose.yml'), handmade, 'utf-8');
    const { runner } = fakeRunner();
    const dock = fakeDocker();
    const { events, onEvent } = collectEvents();

    const result = await runDeploy(IMAGE_PROJECT, {
      cwd,
      onEvent,
      runner,
      docker: dock.docker,
      nginx: fakeNginx().nginx,
    });

    expect(result).toEqual({ ok: false, failedStep: 'up' });
    const fail = events.find((e) => e.status === 'fail');
    expect(fail?.line).toContain('拒绝覆盖');
    expect(fail?.line).toContain('docker-compose.yml');
    // 项目文件原样保留，docker 未被叫起
    expect(readFileSync(resolve(cwd, 'docker-compose.yml'), 'utf-8')).toBe(handmade);
    expect(dock.composeUp).toEqual([]);
  });

  it('既有文件带 marker 头 → 正常覆盖为新生成内容再 up', async () => {
    const cwd = tmpDir();
    writeFileSync(resolve(cwd, 'docker-compose.yml'), `${COMPOSE_MARKER}\nservices:\n  old:\n    image: old:1\n`, 'utf-8');
    const { runner } = fakeRunner();
    const dock = fakeDocker({ containers: [runningContainer('deploy-cli-test-1')] });
    const { onEvent } = collectEvents();

    const result = await runDeploy(IMAGE_PROJECT, {
      cwd,
      onEvent,
      runner,
      docker: dock.docker,
      nginx: fakeNginx().nginx,
    });

    expect(result).toEqual({ ok: true });
    const content = readFileSync(resolve(cwd, 'docker-compose.yml'), 'utf-8');
    expect(content.startsWith(`${COMPOSE_MARKER}\n`)).toBe(true);
    expect(content).toContain('nginx:alpine');
    expect(content).not.toContain('old:1');
    expect(dock.composeUp).toEqual([{ cwd, composeFile: 'docker-compose.yml' }]);
  });
});

describe('core/deploy 步骤超时（终审 M1 防挂起）', () => {
  it('流水线 shell-out 全部挂 timeoutMs（git/钩子/构建/启动/查询 600s），不注入 docker 时超时随 runner 传出', async () => {
    const cwd = tmpDir();
    const server = await startHttpServer();
    try {
      const calls: { cmd: string; args: string[]; opts?: ExecOptions }[] = [];
      const runner: Runner = async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        if (cmd === 'docker' && args[0] === 'ps') {
          return {
            code: 0,
            stdout:
              '{"ID":"abc123","Names":"deploy-cli-test-web-1","Image":"nginx:alpine","State":"running","Status":"Up","Ports":""}\n',
            stderr: '',
          };
        }
        return ok();
      };
      const project: DeployYaml = { ...COMPOSE_PROJECT, healthUrl: server.url };
      const { onEvent } = collectEvents();

      // 不注入 docker：compose/ps 走内部 createDocker(带超时包装的 runner)，可断言超时随命令传出
      const result = await runDeploy(project, { cwd, onEvent, runner, nginx: fakeNginx().nginx });

      expect(result).toEqual({ ok: true });
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call.opts?.timeoutMs).toBe(600_000);
      }
      // 覆盖 git pull 与 docker compose build/up、docker ps 查询三类
      expect(calls.some((c) => c.cmd === 'git')).toBe(true);
      expect(calls.some((c) => c.cmd === 'docker' && c.args.includes('build'))).toBe(true);
      expect(calls.some((c) => c.cmd === 'docker' && c.args.includes('up'))).toBe(true);
      expect(calls.some((c) => c.cmd === 'docker' && c.args[0] === 'ps')).toBe(true);
    } finally {
      await server.close();
    }
  });
});

describe('core/deploy R15① services 口径闭合（spec 6.1 全语义）', () => {
  it('health 步容器判定只看声明服务：非声明服务的 running 不算数；缺省不滤（回归钉）', async () => {
    const webExited: ContainerInfo = {
      ...runningContainer('deploy-cli-test-web-1'),
      state: 'exited',
      status: 'Exited (0) 1 minute ago',
      labels: { 'com.docker.compose.service': 'web' },
    };
    const dbRunning: ContainerInfo = {
      ...runningContainer('deploy-cli-test-db-1'),
      labels: { 'com.docker.compose.service': 'db' },
    };
    const project: DeployYaml = {
      ...COMPOSE_PROJECT,
      deploy: { update: 'none' },
      healthUrl: undefined,
      services: ['web'],
    };

    // 口径差：db 在跑、声明的 web 已停——旧口径（不传 services）会放行，声明服务口径必须判失败
    const { docker } = fakeDocker({ containers: [dbRunning, webExited] });
    const failed = await runDeploy(project, {
      cwd: tmpDir(),
      onEvent: collectEvents().onEvent,
      runner: fakeRunner().runner,
      docker,
      nginx: fakeNginx().nginx,
      applyNginx: false,
    });
    expect(failed).toEqual({ ok: false, failedStep: 'health' });

    // 回归钉：不声明 services 时同样容器放行（缺省=全部，与 R14 口径一致）
    const { docker: dockerAll } = fakeDocker({ containers: [dbRunning, webExited] });
    const okAll = await runDeploy(
      { ...project, services: undefined },
      {
        cwd: tmpDir(),
        onEvent: collectEvents().onEvent,
        runner: fakeRunner().runner,
        docker: dockerAll,
        nginx: fakeNginx().nginx,
        applyNginx: false,
      },
    );
    expect(okAll).toEqual({ ok: true });

    // 声明服务在跑即过：web running、db stopped 同样放行（只看声明服务）
    const webRunning: ContainerInfo = {
      ...runningContainer('deploy-cli-test-web-1'),
      labels: { 'com.docker.compose.service': 'web' },
    };
    const { docker: dockerWeb } = fakeDocker({ containers: [webRunning, webExited] });
    const okWeb = await runDeploy(project, {
      cwd: tmpDir(),
      onEvent: collectEvents().onEvent,
      runner: fakeRunner().runner,
      docker: dockerWeb,
      nginx: fakeNginx().nginx,
      applyNginx: false,
    });
    expect(okWeb).toEqual({ ok: true });
  });
});
