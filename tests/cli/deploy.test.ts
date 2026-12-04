import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { deploy } from '../../src/cli/commands/deploy';
import type { ExecResult, Runner } from '../../src/core/exec';
import type { ContainerInfo, DockerApi } from '../../src/core/docker';
import type { NginxApi, NginxSiteSpec } from '../../src/core/nginx';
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

function configWith(project: { name: string; path: string }): AppConfig {
  return { servers: [], tunnels: [], projects: [{ ...project, deployDir: 'deploy' }] };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (l: string) => out.push(l), error: (l: string) => err.push(l) };
}

function fakeRunner() {
  const calls: { cmd: string; args: string[] }[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    return ok();
  };
  return { runner, calls };
}

function fakeDocker(containers: ContainerInfo[] = []) {
  const composeUp: string[] = [];
  const docker: DockerApi = {
    async listContainers() {
      return containers;
    },
    async logs() {
      return ok();
    },
    async composeUp(_cwd, composeFile) {
      composeUp.push(composeFile);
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
  return { docker, composeUp };
}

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

const COMPOSE_YAML = `name: deploy-cli-test
type: compose
composeFile: docker-compose.yml
deploy: { update: none }
`;

const runningContainer: ContainerInfo = {
  id: 'abc123',
  name: 'deploy-cli-test-proj-deploy-cli-test-1',
  image: 'nginx:alpine',
  state: 'running',
  status: 'Up 2 minutes',
  ports: '',
};

describe('cli/deploy 非 TTY 确认语义', () => {
  it('非 TTY 且无 --yes → 拒绝并提示，不执行任何部署动作', async () => {
    const { out, err, log, error } = capture();
    const { runner, calls } = fakeRunner();
    const dock = fakeDocker();
    const ngx = fakeNginx();
    const dir = tmpProject(COMPOSE_YAML);

    const code = await deploy(['deploy-cli-test'], {
      log,
      error,
      isTTY: false,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('--yes');
    expect(out).toEqual([]);
    expect(calls).toEqual([]);
    expect(dock.composeUp).toEqual([]);
    expect(ngx.applied).toEqual([]);
  });

  it('非 TTY 且带 --yes → 执行部署，输出各步 ✓', async () => {
    const { out, err, log, error } = capture();
    const { runner } = fakeRunner();
    const dock = fakeDocker([runningContainer]);
    const ngx = fakeNginx();
    const dir = tmpProject(COMPOSE_YAML);

    const code = await deploy(['deploy-cli-test', '--yes'], {
      log,
      error,
      isTTY: false,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    const text = out.join('\n');
    expect(text).toContain('[build] ✓');
    expect(text).toContain('[up] ✓');
    expect(text).toContain('部署完成: deploy-cli-test');
    expect(dock.composeUp).toEqual(['docker-compose.yml']);
  });

  it('TTY 无 --yes 也允许执行', async () => {
    const { log, error } = capture();
    const dock = fakeDocker([runningContainer]);
    const dir = tmpProject(COMPOSE_YAML);

    const code = await deploy(['deploy-cli-test'], {
      log,
      error,
      isTTY: true,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      runner: fakeRunner().runner,
      docker: dock.docker,
      nginx: fakeNginx().nginx,
    });

    expect(code).toBe(0);
    expect(dock.composeUp).toHaveLength(1);
  });
});

describe('cli/deploy 参数与选项', () => {
  it('--no-nginx 跳过 nginx 步（applySite 不调用）', async () => {
    const { log, error } = capture();
    const dock = fakeDocker([runningContainer]);
    const ngx = fakeNginx();
    const dir = tmpProject(`name: deploy-cli-test
type: compose
composeFile: docker-compose.yml
nginx: { domain: deploy-cli-test.pyflow.icu, upstream: 127.0.0.1:18080, ssl: none }
deploy: { update: none }
`);

    const code = await deploy(['deploy-cli-test', '--yes', '--no-nginx'], {
      log,
      error,
      isTTY: false,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      runner: fakeRunner().runner,
      docker: dock.docker,
      nginx: ngx.nginx,
    });

    expect(code).toBe(0);
    expect(ngx.applied).toEqual([]);
  });

  it('缺项目名 / 未知参数 → 用法错误返回 1', async () => {
    const { err, log, error } = capture();
    const options = {
      log,
      error,
      isTTY: false,
      load: () => configWith({ name: 'deploy-cli-test', path: '/tmp/deploy-cli-test-none' }),
      runner: fakeRunner().runner,
      docker: fakeDocker().docker,
      nginx: fakeNginx().nginx,
    };

    expect(await deploy([], options)).toBe(1);
    expect(await deploy(['a', 'b'], options)).toBe(1);
    expect(await deploy(['a', '--bogus'], options)).toBe(1);
    expect(err.join('\n')).toContain('用法');
  });

  it('未注册项目 → 报错返回 1', async () => {
    const { err, log, error } = capture();

    const code = await deploy(['deploy-cli-test', '--yes'], {
      log,
      error,
      isTTY: false,
      load: () => ({ servers: [], tunnels: [], projects: [] }),
      runner: fakeRunner().runner,
      docker: fakeDocker().docker,
      nginx: fakeNginx().nginx,
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('未找到项目');
  });

  it('static 型 deploy.build 被忽略时输出 warn 提示改用 pre 钩子（M2-T2 #12）', async () => {
    const { out, log, error } = capture();
    const dir = tmpProject(`name: deploy-cli-test
type: static
root: /var/www/deploy-cli-test
deploy: { build: npm run build }
`);

    const code = await deploy(['deploy-cli-test', '--yes'], {
      log,
      error,
      isTTY: false,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      runner: fakeRunner().runner,
      docker: fakeDocker().docker,
      nginx: fakeNginx().nginx,
    });

    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('deploy.build');
    expect(text).toContain('pre');
  });

  it('USAGE 注明 deploy 不支持 --no-ssl 与替代用法（F13）', async () => {
    const { err, log, error } = capture();

    const code = await deploy(['deploy-cli-test', '--no-ssl'], {
      log,
      error,
      isTTY: false,
      load: () => configWith({ name: 'deploy-cli-test', path: '/tmp/deploy-cli-test-none' }),
      runner: fakeRunner().runner,
      docker: fakeDocker().docker,
      nginx: fakeNginx().nginx,
    });

    expect(code).toBe(1);
    const text = err.join('\n');
    expect(text).toContain('用法');
    expect(text).toContain('nginx apply');
    expect(text).toContain('--no-ssl');
  });
});
