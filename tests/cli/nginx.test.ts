import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { nginx } from '../../src/cli/commands/nginx';
import type { NginxApi, NginxSiteSpec } from '../../src/core/nginx';
import type { AppConfig } from '../../src/types';

function configWith(project: { name: string; path: string }): AppConfig {
  return { servers: [], tunnels: [], projects: [{ ...project, deployDir: 'deploy' }] };
}

/** fake NginxApi：记录调用并返回罐头结果 */
function fakeApi(listSites: () => string[] = () => []) {
  const applied: NginxSiteSpec[] = [];
  const removed: string[] = [];
  const api: NginxApi = {
    async applySite(spec) {
      applied.push(spec);
    },
    async removeSite(slug) {
      removed.push(slug);
    },
    async listSites() {
      return listSites();
    },
    async requestCert(domain) {
      return {
        tool: 'acme.sh',
        certPath: `/root/.acme.sh/${domain}/fullchain.cer`,
        keyPath: `/root/.acme.sh/${domain}/${domain}.key`,
      };
    },
  };
  return { api, applied, removed };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (l: string) => out.push(l), error: (l: string) => err.push(l) };
}

/** 临时项目目录（测试资源前缀 deploy-cli-test-），写入给定 deploy.yaml */
function tmpProject(yaml: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  writeFileSync(resolve(dir, 'deploy.yaml'), yaml, 'utf-8');
  return dir;
}

const STATIC_YAML = `name: deploy-cli-test
type: static
root: /var/www/deploy-cli-test
nginx: { domain: deploy-cli-test.pyflow.icu, ssl: acme }
`;

describe('cli/nginx apply', () => {
  it('static 型：组 NginxSiteSpec（slug=项目 name，root 来自 deploy.yaml）并调用 applySite', async () => {
    const { api, applied } = fakeApi();
    const { out, err, log, error } = capture();
    const dir = tmpProject(STATIC_YAML);

    const code = await nginx(['apply', 'deploy-cli-test'], {
      log,
      error,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      api,
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(applied).toEqual([
      {
        slug: 'deploy-cli-test',
        serverName: 'deploy-cli-test.pyflow.icu',
        ssl: 'acme',
        root: '/var/www/deploy-cli-test',
      },
    ]);
    // 命名空间约定：slug=项目名，conf 恒为 deploy-cli-<slug>.conf（测试项目双前缀属预期）
    expect(out.join('\n')).toContain('deploy-cli-deploy-cli-test.conf');
  });

  it('--no-ssl 覆盖为 ssl:none', async () => {
    const { api, applied } = fakeApi();
    const { log, error } = capture();
    const dir = tmpProject(STATIC_YAML);

    const code = await nginx(['apply', 'deploy-cli-test', '--no-ssl'], {
      log,
      error,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      api,
    });

    expect(code).toBe(0);
    expect(applied[0]?.ssl).toBe('none');
  });

  it('image 型代理：upstream 来自 nginx.upstream', async () => {
    const { api, applied } = fakeApi();
    const { log, error } = capture();
    const dir = tmpProject(`name: deploy-cli-test
type: image
image: nginx:alpine
nginx: { domain: deploy-cli-test.pyflow.icu, upstream: 127.0.0.1:18080, ssl: none }
`);

    const code = await nginx(['apply', 'deploy-cli-test'], {
      log,
      error,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      api,
    });

    expect(code).toBe(0);
    expect(applied[0]).toEqual({
      slug: 'deploy-cli-test',
      serverName: 'deploy-cli-test.pyflow.icu',
      ssl: 'none',
      upstream: '127.0.0.1:18080',
    });
    expect(applied[0]?.root).toBeUndefined();
  });

  it('未注册项目 → 退出 1 提示先 project add', async () => {
    const { api } = fakeApi();
    const { err, log, error } = capture();

    const code = await nginx(['apply', 'no-such'], {
      log,
      error,
      load: () => configWith({ name: 'x', path: '/x' }),
      api,
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('未找到项目');
  });

  it('ssl:custom 无 certPath/keyPath 来源 → 退出 1 提示', async () => {
    const { api } = fakeApi();
    const { err, log, error } = capture();
    const dir = tmpProject(`name: deploy-cli-test
type: static
root: /var/www/x
nginx: { domain: deploy-cli-test.pyflow.icu, ssl: custom }
`);

    const code = await nginx(['apply', 'deploy-cli-test'], {
      log,
      error,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      api,
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('ssl:custom');
  });

  it('applySite 失败（nginx -t 回滚）→ 退出 1 且错误信息含 stderr 摘要', async () => {
    const { api } = fakeApi();
    const failApi: NginxApi = {
      ...api,
      async applySite() {
        throw new Error(
          'nginx -t 校验失败，已回滚站点配置 /etc/nginx/sites-available/deploy-cli-x.conf: 命令失败: nginx -t（exit 1）: nginx: [emerg] syntax error',
        );
      },
    };
    const { err, log, error } = capture();
    const dir = tmpProject(STATIC_YAML);

    const code = await nginx(['apply', 'deploy-cli-test'], {
      log,
      error,
      load: () => configWith({ name: 'deploy-cli-test', path: dir }),
      api: failApi,
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('syntax error');
    expect(err.join('\n')).toContain('nginx -t');
  });
});

describe('cli/nginx remove/list', () => {
  it('remove 透传 slug 并输出 conf 名', async () => {
    const { api, removed } = fakeApi();
    const { out, log, error } = capture();

    const code = await nginx(['remove', 'deploy-cli-test'], {
      log,
      error,
      load: () => configWith({ name: 'x', path: '/x' }),
      api,
    });

    expect(code).toBe(0);
    expect(removed).toEqual(['deploy-cli-test']);
    expect(out.join('\n')).toContain('deploy-cli-deploy-cli-test.conf');
  });

  it('list 输出 SLUG 表', async () => {
    const { api } = fakeApi(() => ['a', 'b']);
    const { out, err, log, error } = capture();

    const code = await nginx(['list'], {
      log,
      error,
      load: () => configWith({ name: 'x', path: '/x' }),
      api,
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toEqual(['SLUG', 'a', 'b']);
  });

  it('remove 识别 -h/--help 输出用法退出 0，不把 --help 当 slug（F9）', async () => {
    const { api, removed } = fakeApi();
    const { out, err, log, error } = capture();

    for (const flag of ['-h', '--help']) {
      const code = await nginx(['remove', flag], {
        log,
        error,
        load: () => configWith({ name: 'x', path: '/x' }),
        api,
      });
      expect(code).toBe(0);
    }
    expect(removed).toEqual([]);
    expect(out.join('\n')).toContain('用法');
    expect(err).toEqual([]);
  });

  it('remove 拒绝 - 开头参数（M2-T2 #6），不把参数当 slug', async () => {
    const { api, removed } = fakeApi();
    const { err, log, error } = capture();

    for (const arg of ['--force', '-x', '--']) {
      const code = await nginx(['remove', arg], {
        log,
        error,
        load: () => configWith({ name: 'x', path: '/x' }),
        api,
      });
      expect(code).toBe(1);
    }
    expect(removed).toEqual([]);
    expect(err.join('\n')).toContain('未知参数');
  });

  it('apply 识别 -h/--help 输出用法退出 0（F9 子命令一致性）', async () => {
    const { api } = fakeApi();
    const { out, err, log, error } = capture();

    const code = await nginx(['apply', '--help'], {
      log,
      error,
      load: () => configWith({ name: 'x', path: '/x' }),
      api,
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out.join('\n')).toContain('用法');
  });
});
