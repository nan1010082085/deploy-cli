import { describe, it, expect, vi } from 'vitest';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { createNginx, renderServerBlock, resolveNginxPaths } from '../../src/core/nginx';
import { ExecError, type ExecOptions, type ExecResult, type Runner } from '../../src/core/exec';
import type { NginxSiteSpec } from '../../src/core/nginx';

interface Call {
  cmd: string;
  args: string[];
  opts?: ExecOptions;
}

/** fake Runner：记录调用并返回罐头输出 */
function fakeRunner(
  responder: (cmd: string, args: string[], opts?: ExecOptions) => ExecResult = () => ({ code: 0, stdout: '', stderr: '' }),
) {
  const calls: Call[] = [];
  const runner: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return responder(cmd, args, opts);
  };
  return { runner, calls };
}

/** 临时 sites-available/sites-enabled 目录（测试资源前缀 deploy-cli-test-） */
function tmpNginxDirs(): { sitesAvailable: string; sitesEnabled: string } {
  const base = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  const sitesAvailable = join(base, 'sites-available');
  const sitesEnabled = join(base, 'sites-enabled');
  mkdirSync(sitesAvailable);
  mkdirSync(sitesEnabled);
  return { sitesAvailable, sitesEnabled };
}

function readConf(dir: string, name: string): string {
  return readFileSync(join(dir, name), 'utf-8');
}

const STATIC_SPEC: NginxSiteSpec = {
  slug: 'x',
  serverName: 'example.com',
  root: '/var/www/x',
  ssl: 'none',
};

describe('core/nginx renderServerBlock', () => {
  it('静态型：含 server_name / root / listen 80', () => {
    const block = renderServerBlock(STATIC_SPEC);
    expect(block).toContain('server_name example.com');
    expect(block).toContain('root /var/www/x');
    expect(block).toContain('listen 80');
    expect(block).not.toContain('listen 443');
  });

  it('代理型：含 proxy_pass http://<upstream> 与 Host/X-Real-IP 头', () => {
    const block = renderServerBlock({ slug: 'x', serverName: 'example.com', upstream: '127.0.0.1:3000', ssl: 'none' });
    expect(block).toContain('proxy_pass http://127.0.0.1:3000');
    expect(block).toContain('proxy_set_header Host');
    expect(block).toContain('X-Real-IP');
  });

  it("ssl!=='none'：含 listen 443 ssl 与证书路径", () => {
    const block = renderServerBlock({
      slug: 'x',
      serverName: 'example.com',
      root: '/var/www/x',
      ssl: 'custom',
      certPath: '/etc/ssl/certs/example.com.pem',
      keyPath: '/etc/ssl/private/example.com.key',
    });
    expect(block).toContain('listen 443 ssl');
    expect(block).toContain('/etc/ssl/certs/example.com.pem');
    expect(block).toContain('/etc/ssl/private/example.com.key');
  });
});

describe('core/nginx applySite', () => {
  it('成功序：写文件 → 建软链 → nginx -t → nginx -s reload', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    let stateAtTest: { conf: boolean; link: boolean } | undefined;
    const { runner, calls } = fakeRunner((_cmd, args) => {
      if (args[0] === '-t') {
        stateAtTest = {
          conf: existsSync(join(sitesAvailable, 'deploy-cli-x.conf')),
          link: lstatSync(join(sitesEnabled, 'deploy-cli-x.conf')).isSymbolicLink(),
        };
      }
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await nginx.applySite(STATIC_SPEC);

    // nginx -t 时文件与软链均已就位（写盘先于软链先于校验）
    expect(stateAtTest).toEqual({ conf: true, link: true });
    // Runner 调用序列 = nginx -t → nginx -s reload
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['nginx', ['-t']],
      ['nginx', ['-s', 'reload']],
    ]);
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toContain('server_name example.com');
    // 成功后清理 .bak/.new
    expect(readdirSync(sitesAvailable).sort()).toEqual(['deploy-cli-x.conf']);
    expect(readdirSync(sitesEnabled)).toEqual(['deploy-cli-x.conf']);
  });

  it('nginx -t 失败时回滚：既有站点恢复 .bak 内容、未调用 reload、抛 ExecError 含 stderr', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    const { runner, calls } = fakeRunner((_cmd, args) => {
      if (args[0] === '-t') return { code: 1, stdout: '', stderr: 'nginx: [emerg] syntax error\n更多细节\n' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.applySite(STATIC_SPEC)).rejects.toThrow(ExecError);
    await expect(nginx.applySite(STATIC_SPEC)).rejects.toThrow(/syntax error/);

    // 未调用 reload
    expect(calls.map((c) => c.args)).toEqual([['-t'], ['-t']]);
    // 既有站点恢复 .bak 内容
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('OLD CONTENT');
    // 清理回滚残留
    expect(readdirSync(sitesAvailable).sort()).toEqual(['deploy-cli-x.conf']);
  });

  it('失败信息 stderr 摘要优先错误行：进度行不挤掉尾部真错误（R12 同缺陷同修）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner } = fakeRunner((_cmd, args) => {
      if (args[0] === '-t') {
        return {
          code: 1,
          stdout: '',
          stderr: [
            'checking upstream availability',
            'waiting for workers to settle',
            'reloading listeners',
            'draining connections',
            'nginx: [emerg] bind() to 127.0.0.1:18080 failed (98: Address already in use)',
          ].join('\n'),
        };
      }
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    try {
      await nginx.applySite(STATIC_SPEC);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('Address already in use');
    expect(message).not.toContain('checking upstream availability');
  });

  it('nginx -t 失败时回滚：新建站点文件被删除、软链移除、未调用 reload', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner, calls } = fakeRunner((_cmd, args) => {
      if (args[0] === '-t') return { code: 1, stdout: '', stderr: 'nginx: [emerg] unexpected end' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.applySite(STATIC_SPEC)).rejects.toThrow(ExecError);

    expect(calls.map((c) => c.args)).toEqual([['-t']]);
    expect(existsSync(join(sitesAvailable, 'deploy-cli-x.conf'))).toBe(false);
    expect(existsSync(join(sitesEnabled, 'deploy-cli-x.conf'))).toBe(false);
    expect(readdirSync(sitesAvailable)).toEqual([]);
    expect(readdirSync(sitesEnabled)).toEqual([]);
  });

  it("ssl:'acme'：先上线 HTTP 块供签发，再换发后写 443 块", async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    let confAtIssue = '';
    const { runner, calls } = fakeRunner((cmd, args) => {
      if (cmd === '/root/.acme.sh/acme.sh' && args[0] === '--issue') {
        confAtIssue = readConf(sitesAvailable, 'deploy-cli-x.conf');
      }
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await nginx.applySite({ slug: 'x', serverName: 'deploy-cli-test.pyflow.icu', root: '/var/www/x', ssl: 'acme' });

    // 签发时 HTTP 块已上线（含 server_name 供 --nginx 匹配），且不含 443
    expect(confAtIssue).toContain('server_name deploy-cli-test.pyflow.icu');
    expect(confAtIssue).toContain('listen 80');
    expect(confAtIssue).not.toContain('listen 443');
    // Runner 序：nginx -t → reload → 探测 acme.sh → acme.sh --issue → 证书文件探测（F3）→ nginx -t → reload
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['nginx', ['-t']],
      ['nginx', ['-s', 'reload']],
      ['sh', ['-c', 'test -x /root/.acme.sh/acme.sh']],
      ['/root/.acme.sh/acme.sh', ['--issue', '--nginx', '-d', 'deploy-cli-test.pyflow.icu']],
      ['sh', ['-c', 'test -f "/root/.acme.sh/deploy-cli-test.pyflow.icu/fullchain.cer"']],
      ['nginx', ['-t']],
      ['nginx', ['-s', 'reload']],
    ]);
    // 最终 conf 为 443 块 + 证书路径
    const final = readConf(sitesAvailable, 'deploy-cli-x.conf');
    expect(final).toContain('listen 443 ssl');
    expect(final).toContain('/root/.acme.sh/deploy-cli-test.pyflow.icu/fullchain.cer');
    expect(final).toContain('/root/.acme.sh/deploy-cli-test.pyflow.icu/deploy-cli-test.pyflow.icu.key');
  });
});

describe('core/nginx 命名空间护栏', () => {
  it("applySite({slug:'x'}) 写盘路径恒为 deploy-cli-x.conf（前缀由模块拼接）", async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await nginx.applySite(STATIC_SPEC);

    expect(readdirSync(sitesAvailable)).toEqual(['deploy-cli-x.conf']);
    expect(readdirSync(sitesEnabled)).toEqual(['deploy-cli-x.conf']);
  });

  it('slug 含 /、..、大写、空 → 抛错且无任何写/删调用', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    for (const slug of ['a/b', '..', 'ABC', 'a.b', '']) {
      await expect(nginx.applySite({ ...STATIC_SPEC, slug, ssl: 'acme' })).rejects.toThrow(/slug/);
      await expect(nginx.removeSite(slug)).rejects.toThrow(/slug/);
    }

    // 校验先于一切：Runner 零调用（含 requestCert 探测）、目录无任何写入
    expect(calls).toEqual([]);
    expect(readdirSync(sitesAvailable)).toEqual([]);
    expect(readdirSync(sitesEnabled)).toEqual([]);
  });

  it('临时/备份文件带隐藏前缀，任何 include 通配（*.conf 或裸 *）都吸不进（R7）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'OLD', 'utf-8');
    let namesAtTest: string[] = [];
    const { runner } = fakeRunner((_cmd, args) => {
      if (args[0] === '-t') namesAtTest = readdirSync(sitesAvailable);
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await nginx.applySite(STATIC_SPEC);

    // 写盘窗口内：备份 .deploy-cli-x.conf.bak 已就位（隐藏前缀），且无任何非隐藏临时/备份残留
    expect(namesAtTest).toContain('.deploy-cli-x.conf.bak');
    for (const name of namesAtTest) {
      if (name !== 'deploy-cli-x.conf') {
        expect(name.startsWith('.')).toBe(true);
      }
    }
    // 成功后清干净
    expect(readdirSync(sitesAvailable)).toEqual(['deploy-cli-x.conf']);
    expect(readdirSync(sitesEnabled)).toEqual(['deploy-cli-x.conf']);
  });

  it('removeSite 永不触碰非 deploy-cli-*.conf', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'schema-platform.conf'), 'SHARED', 'utf-8');
    writeFileSync(join(sitesAvailable, 'deploy-cli-schema-platform.conf'), 'SITE', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-schema-platform.conf'), 'SITE', 'utf-8');
    const { runner } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await nginx.removeSite('schema-platform');

    // 实际删除的是 deploy-cli-schema-platform.conf，共享 conf 纹丝不动
    expect(readConf(sitesAvailable, 'schema-platform.conf')).toBe('SHARED');
    expect(existsSync(join(sitesAvailable, 'deploy-cli-schema-platform.conf'))).toBe(false);
  });
});

describe('core/nginx removeSite', () => {
  it('成功序：删 conf+软链 → nginx -t → reload', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await nginx.removeSite('x');

    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['nginx', ['-t']],
      ['nginx', ['-s', 'reload']],
    ]);
    expect(existsSync(join(sitesAvailable, 'deploy-cli-x.conf'))).toBe(false);
    expect(existsSync(join(sitesEnabled, 'deploy-cli-x.conf'))).toBe(false);
    expect(readdirSync(sitesAvailable)).toEqual([]);
  });

  it('nginx -t 失败时回滚：conf 与软链均恢复、未调用 reload（R2 对等回滚）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    const { runner, calls } = fakeRunner((_cmd, args) => {
      if (args[0] === '-t') return { code: 1, stdout: '', stderr: 'nginx: [emerg] invalid variable' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.removeSite('x')).rejects.toThrow(ExecError);
    await expect(nginx.removeSite('x')).rejects.toThrow(/invalid variable/);

    expect(calls.map((c) => c.args)).toEqual([['-t'], ['-t']]);
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('SITE');
    expect(lstatSync(join(sitesEnabled, 'deploy-cli-x.conf')).isSymbolicLink()).toBe(true);
  });

  it('未找到站点 conf → 抛错且不调用 nginx', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.removeSite('x')).rejects.toThrow(/未找到/);
    expect(calls).toEqual([]);
  });
});

describe('core/nginx requestCert', () => {
  const DOMAIN = 'deploy-cli-test.pyflow.icu';

  it('优先 acme.sh：两者都在 → 调 acme.sh 系命令，返回 /root/.acme.sh/<domain>/ 下 certPath/keyPath', async () => {
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    const cert = await nginx.requestCert(DOMAIN);

    expect(cert.tool).toBe('acme.sh');
    expect(cert.certPath).toBe(`/root/.acme.sh/${DOMAIN}/fullchain.cer`);
    expect(cert.keyPath).toBe(`/root/.acme.sh/${DOMAIN}/${DOMAIN}.key`);
    const issued = calls.find((c) => c.cmd === '/root/.acme.sh/acme.sh');
    expect(issued?.args).toEqual(['--issue', '--nginx', '-d', DOMAIN]);
    // 不得调用 certbot 签发
    expect(calls.find((c) => c.cmd === 'certbot')).toBeUndefined();
  });

  it('acme.sh 缺席时 certbot --nginx 兜底，返回 /etc/letsencrypt/live/<domain>/ 下路径', async () => {
    const { runner, calls } = fakeRunner((cmd, args) => {
      if (args[1]?.includes('acme.sh')) return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    const cert = await nginx.requestCert(DOMAIN);

    expect(cert.tool).toBe('certbot');
    expect(cert.certPath).toBe(`/etc/letsencrypt/live/${DOMAIN}/fullchain.pem`);
    expect(cert.keyPath).toBe(`/etc/letsencrypt/live/${DOMAIN}/privkey.pem`);
    const issued = calls.find((c) => c.cmd === 'certbot');
    expect(issued?.args).toContain('--nginx');
    expect(issued?.args).toContain(DOMAIN);
  });

  it('acme.sh 与 certbot 都无 → 抛错提示安装', async () => {
    const { runner } = fakeRunner(() => ({ code: 1, stdout: '', stderr: '' }));
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    await expect(nginx.requestCert(DOMAIN)).rejects.toThrow(/安装/);
  });
});

describe('core/nginx 渲染字段形状校验（conf 注入面）', () => {
  it('serverName 拒绝 conf 元字符/非域名（#、;、{}、空白、换行）', async () => {
    for (const serverName of ['x # y', 'x;y', 'x }', 'x {', 'a b', 'x\ny', 'x"y', '']) {
      expect(() => renderServerBlock({ slug: 'x', serverName, root: '/var/www/x', ssl: 'none' })).toThrow(/serverName/);
    }
    // 校验先于一切：applySite 不得触发任何 runner 调用（含 requestCert）
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });
    await expect(nginx.applySite({ slug: 'x', serverName: 'x # y', root: '/var/www/x', ssl: 'acme' })).rejects.toThrow(/serverName/);
    expect(calls).toEqual([]);
  });

  it('root/certPath/keyPath 拒绝非绝对路径与 conf 元字符', () => {
    for (const root of ['relative/path', '/var/www/x;evil', '/var/www/#x', '/var/www/{x}', '/var/www/a b', 'C:\\www']) {
      expect(() => renderServerBlock({ slug: 'x', serverName: 'example.com', root, ssl: 'none' })).toThrow(/root/);
    }
    for (const certPath of ['/etc/ssl/c.pem;evil', 'relative.pem', '/etc/ssl/c c.pem']) {
      expect(() =>
        renderServerBlock({
          slug: 'x',
          serverName: 'example.com',
          root: '/var/www/x',
          ssl: 'custom',
          certPath,
          keyPath: '/etc/ssl/k.pem',
        }),
      ).toThrow(/certPath/);
    }
  });

  it('upstream 拒绝非 host:port 与 conf 元字符', () => {
    for (const upstream of ['127.0.0.1', '127.0.0.1:99999', '127.0.0.1:3000;evil', 'host name:80', '127.0.0.1:3000 #', '']) {
      expect(() => renderServerBlock({ slug: 'x', serverName: 'example.com', upstream, ssl: 'none' })).toThrow(/upstream/);
    }
  });
});

describe('core/nginx Runner reject 通道回滚（R2 不因执行通道漏回滚）', () => {
  it('nginx -t Runner reject：applySite 既有站点恢复 .bak、未 reload、抛出原错误', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    const boom = new ExecError('spawn 失败: nginx -t', { code: 127, stdout: '', stderr: 'spawn 失败: nginx -t\n' });
    const { runner, calls } = fakeRunner(() => {
      throw boom;
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.applySite(STATIC_SPEC)).rejects.toBe(boom);

    expect(calls.map((c) => c.args)).toEqual([['-t']]);
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('OLD CONTENT');
    expect(readdirSync(sitesAvailable).sort()).toEqual(['deploy-cli-x.conf']);
  });

  it('nginx -t Runner reject：removeSite 恢复 conf 与软链、未 reload、抛出原错误', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    const boom = new ExecError('timeout: nginx -t', { code: 124, stdout: '', stderr: 'timeout: nginx -t\n' });
    const { runner, calls } = fakeRunner(() => {
      throw boom;
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.removeSite('x')).rejects.toBe(boom);

    expect(calls.map((c) => c.args)).toEqual([['-t']]);
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('SITE');
    expect(lstatSync(join(sitesEnabled, 'deploy-cli-x.conf')).isSymbolicLink()).toBe(true);
    expect(readdirSync(sitesAvailable).sort()).toEqual(['deploy-cli-x.conf']);
  });
});

describe('core/nginx resolveNginxPaths 路径探测', () => {
  it('sites-available 与 sites-enabled 同在 → sites 模式（软链）', () => {
    const paths = resolveNginxPaths((p) => p === '/etc/nginx/sites-available' || p === '/etc/nginx/sites-enabled');
    expect(paths).toEqual({ sitesAvailable: '/etc/nginx/sites-available', sitesEnabled: '/etc/nginx/sites-enabled' });
  });

  it('仅 sites-available（nginx.conf 直接 include 布局）→ conf.d 模式（无软链）', () => {
    const paths = resolveNginxPaths((p) => p === '/etc/nginx/sites-available');
    expect(paths).toEqual({ sitesAvailable: '/etc/nginx/conf.d' });
    expect(paths.sitesEnabled).toBeUndefined();
  });

  it('两者都无 → conf.d 模式', () => {
    const paths = resolveNginxPaths(() => false);
    expect(paths).toEqual({ sitesAvailable: '/etc/nginx/conf.d' });
    expect(paths.sitesEnabled).toBeUndefined();
  });
});

describe('core/nginx listSites', () => {
  it('只列 deploy-cli-*.conf 的 slug，忽略 .bak/.new 与他方 conf', async () => {
    const { sitesAvailable } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-a.conf'), '', 'utf-8');
    writeFileSync(join(sitesAvailable, 'deploy-cli-b.conf'), '', 'utf-8');
    writeFileSync(join(sitesAvailable, 'deploy-cli-c.conf.bak'), '', 'utf-8');
    writeFileSync(join(sitesAvailable, 'deploy-cli-d.conf.new'), '', 'utf-8');
    writeFileSync(join(sitesAvailable, 'schema-platform.conf'), '', 'utf-8');
    const { runner } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled: join(sitesAvailable, '..', 'sites-enabled') });

    await expect(nginx.listSites()).resolves.toEqual(['a', 'b']);
  });
});

describe('core/nginx slug 正则收紧（M2-T2 #6）', () => {
  it('slug 拒绝连字符开头（^[a-z0-9][a-z0-9-]*$），且先于一切写/删', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    for (const slug of ['-x', '-foo', '-']) {
      await expect(nginx.applySite({ ...STATIC_SPEC, slug })).rejects.toThrow(/slug/);
      await expect(nginx.removeSite(slug)).rejects.toThrow(/slug/);
    }
    expect(calls).toEqual([]);
    expect(readdirSync(sitesAvailable)).toEqual([]);
  });
});

describe('core/nginx requestCert 入参校验（M2-T2 #7）', () => {
  it('非法 domain 拒绝且零调用（DOMAIN_RE 校验，防 conf/shell 注入）', async () => {
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    for (const domain of ['bad domain', 'x;rm -rf /', 'a#b', '', 'x\ny', '../etc']) {
      await expect(nginx.requestCert(domain)).rejects.toThrow(/domain/);
    }
    expect(calls).toEqual([]);
  });
});

describe('core/nginx 写盘段回滚（M2-T2 #8）', () => {
  /** sitesEnabled 指向普通文件的布局：symlinkSync 必失败（ENOTDIR），模拟软链落地异常 */
  function brokenEnabledDirs(): { base: string; sitesAvailable: string; sitesEnabled: string } {
    const base = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    const sitesAvailable = join(base, 'sites-available');
    mkdirSync(sitesAvailable);
    const sitesEnabled = join(base, 'not-a-dir');
    writeFileSync(sitesEnabled, '', 'utf-8');
    return { base, sitesAvailable, sitesEnabled };
  }

  it('rename/symlink 失败纳入同一回滚：既有站点恢复原内容、无 .bak/.new 残留、未跑 nginx', async () => {
    const { sitesAvailable, sitesEnabled } = brokenEnabledDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.applySite(STATIC_SPEC)).rejects.toThrow();

    expect(calls).toEqual([]);
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('OLD CONTENT');
    expect(readdirSync(sitesAvailable).sort()).toEqual(['deploy-cli-x.conf']);
  });

  it('rename/symlink 失败：新建站点不残留 conf/.new', async () => {
    const { sitesAvailable, sitesEnabled } = brokenEnabledDirs();
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.applySite(STATIC_SPEC)).rejects.toThrow();

    expect(calls).toEqual([]);
    expect(readdirSync(sitesAvailable)).toEqual([]);
  });
});

describe('core/nginx acme 证书路径兜底（F3）', () => {
  const DOMAIN = 'deploy-cli-test.pyflow.icu';

  it('<domain>_ecc 目录下证书生效（acme.sh 默认 EC 密钥落 _ecc）', async () => {
    const { runner, calls } = fakeRunner((cmd, args) => {
      if (cmd === 'sh' && args[1]?.includes('_ecc')) return { code: 0, stdout: '', stderr: '' };
      if (cmd === 'sh' && args[1]?.startsWith('test -f')) return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    const cert = await nginx.requestCert(DOMAIN);

    expect(cert.tool).toBe('acme.sh');
    expect(cert.certPath).toBe(`/root/.acme.sh/${DOMAIN}_ecc/fullchain.cer`);
    expect(cert.keyPath).toBe(`/root/.acme.sh/${DOMAIN}_ecc/${DOMAIN}.key`);
    expect(calls.some((c) => c.cmd === 'sh' && c.args[1]?.includes('_ecc'))).toBe(true);
  });

  it('两路探测都落空 → 明确报出探测过的证书路径，不等 nginx -t 才炸', async () => {
    const { runner } = fakeRunner((cmd, args) => {
      if (cmd === 'sh' && args[1]?.startsWith('test -f')) return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    await expect(nginx.requestCert(DOMAIN)).rejects.toThrow(/fullchain\.cer/);
  });
});

describe('core/nginx reload 失败文案（F6 + F11 补测）', () => {
  function reloadFailRunner() {
    return fakeRunner((cmd, args) => {
      if (cmd === 'nginx' && args[0] === '-t') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: 'nginx: reload failed' };
    });
  }

  it('新建站点 reload 失败：不提不存在的 .bak，指向 conf 与重试路径', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner } = reloadFailRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    try {
      await nginx.applySite(STATIC_SPEC);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('reload');
    expect(message).toContain('deploy-cli-x.conf');
    expect(message).not.toContain('.bak');
  });

  it('既有站点 reload 失败：提示保留 .bak 供人工恢复', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    const { runner } = reloadFailRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    try {
      await nginx.applySite(STATIC_SPEC);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('.bak');
    expect(message).toContain('保留备份');
  });

  it('removeSite reload 失败：同样走 ExecError 且保留 .bak（F11 补测）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    writeFileSync(join(sitesEnabled, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    const { runner } = reloadFailRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    try {
      await nginx.removeSite('x');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('.bak');
    expect(readdirSync(sitesAvailable).sort()).toEqual(['.deploy-cli-x.conf.bak']);
  });
});

describe("core/nginx ssl:'acme' 签发失败状态注明（F7）", () => {
  it('签发失败信息注明「HTTP 块已上线」，conf 保留 HTTP-only 状态', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner } = fakeRunner((cmd) => {
      if (cmd === 'nginx') return { code: 0, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: '' }; // acme.sh/certbot 探测均失败
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    try {
      await nginx.applySite({ slug: 'x', serverName: 'deploy-cli-test.pyflow.icu', root: '/var/www/x', ssl: 'acme' });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('HTTP 块已上线');
    expect(message).toContain('未找到');
    const conf = readConf(sitesAvailable, 'deploy-cli-x.conf');
    expect(conf).toContain('listen 80');
    expect(conf).not.toContain('listen 443');
  });

  it('签发失败保留 ExecError 语义（R13 Minor 3）：result（exit 码/stderr）随原对象透传', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const { runner } = fakeRunner((cmd) => {
      if (cmd === 'nginx') return { code: 0, stdout: '', stderr: '' };
      if (cmd === '/root/.acme.sh/acme.sh') return { code: 1, stdout: '', stderr: 'acme.sh: issue failed detail\n' };
      return { code: 0, stdout: '', stderr: '' }; // test -x 探测在场
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let caught: unknown;
    try {
      await nginx.applySite({ slug: 'x', serverName: 'deploy-cli-test.pyflow.icu', root: '/var/www/x', ssl: 'acme' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExecError);
    const execErr = caught as ExecError;
    expect(execErr.message).toContain('HTTP 块已上线');
    expect(execErr.message).toContain('issue failed detail');
    expect(execErr.result.code).toBe(1);
    expect(execErr.result.stderr).toContain('issue failed detail');
  });
});

describe('core/nginx removeSite 写盘段回滚（R13 Important）', () => {
  it('unlink(软链) 失败不得半删：conf 整体恢复、抛原始错误、未跑 nginx', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    // 软链位置放非空目录：pathExists 为真（hadLink）但 unlinkSync 必抛（对目录 unlink）
    const linkPath = join(sitesEnabled, 'deploy-cli-x.conf');
    mkdirSync(linkPath);
    writeFileSync(join(linkPath, 'inner'), '', 'utf-8');
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    await expect(nginx.removeSite('x')).rejects.toThrow(/EISDIR|EPERM|directory|illegal operation/i);

    // 不得半删：conf 原位原内容、无 .bak 残留、runner 零调用
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('SITE');
    expect(readdirSync(sitesAvailable).sort()).toEqual(['deploy-cli-x.conf']);
    expect(calls).toEqual([]);
  });

  it('回滚单项失败记 stderr 继续恢复其余项，抛原始错误不被回滚异常掩盖（R13）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    // sites-available 只读：renameSync(conf,bak) 即抛 EACCES，回滚第一步（无 bak 可恢复）也必失败
    chmodSync(sitesAvailable, 0o555);
    const { runner } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let caught: unknown;
    let errLines: string[] = [];
    try {
      await nginx.removeSite('x');
    } catch (error) {
      caught = error;
    } finally {
      errLines = errSpy.mock.calls.map((call) => String(call[0]));
      errSpy.mockRestore();
    }

    // 抛出的是原始 EACCES，不是回滚步骤的 ENOENT
    expect((caught as Error).message).toMatch(/EACCES|permission denied/i);
    expect((caught as Error).message).not.toMatch(/ENOENT/);
    // 回滚失败记 stderr（continue 恢复其余项）
    expect(errLines.length).toBeGreaterThan(0);
    expect(errLines[0]).toContain('回滚');
    // conf 未被挪走
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('SITE');
  });
});

describe('core/nginx reload 失败 reject 通道口径（R13 Minor 4）', () => {
  it('新建站点 reload Runner-reject：同 F6 条件化文案（不提 .bak），原始信息保留', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    const boom = new ExecError('timeout: nginx -s reload', { code: 124, stdout: '', stderr: 'timeout: nginx -s reload\n' });
    const { runner } = fakeRunner((cmd, args) => {
      if (args[0] === '-t') return { code: 0, stdout: '', stderr: '' };
      throw boom;
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    let caught: unknown;
    try {
      await nginx.applySite(STATIC_SPEC);
    } catch (error) {
      caught = error;
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('reload');
    expect(message).toContain('deploy-cli-x.conf');
    expect(message).not.toContain('.bak');
    expect(message).toContain('timeout: nginx -s reload');
    // ExecError 语义保留（result 透传）
    expect(caught).toBeInstanceOf(ExecError);
    expect((caught as ExecError).result.code).toBe(124);
  });

  it('既有站点 reload Runner-reject：提示保留 .bak 供人工恢复（Minor 4）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD CONTENT', 'utf-8');
    const boom = new ExecError('spawn 失败: nginx -s reload', { code: 127, stdout: '', stderr: 'spawn 失败\n' });
    const { runner } = fakeRunner((cmd, args) => {
      if (args[0] === '-t') return { code: 0, stdout: '', stderr: '' };
      throw boom;
    });
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });

    let message = '';
    try {
      await nginx.applySite(STATIC_SPEC);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('.bak');
    expect(message).toContain('保留备份');
    expect(message).toContain('spawn 失败: nginx -s reload');
  });
});

describe('core/nginx requestCert 证书探测引号（R13 Minor 2）', () => {
  it('*. 泛域名探测路径加双引号，不被 sh glob 展开', async () => {
    const { runner, calls } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable: '/nonexistent' });

    const cert = await nginx.requestCert('*.deploy-cli-test.pyflow.icu');

    expect(cert.certPath).toBe('/root/.acme.sh/*.deploy-cli-test.pyflow.icu/fullchain.cer');
    const probe = calls.find((c) => c.cmd === 'sh' && c.args[1]?.startsWith('test -f'));
    expect(probe?.args[1]).toBe('test -f "/root/.acme.sh/*.deploy-cli-test.pyflow.icu/fullchain.cer"');
  });
});

describe('core/nginx 回滚守护可注入 sink（M3 递延 #3）', () => {
  it('guardedRestore 失败行进注入 sink、不打裸 console.error；缺省 sink 仍走 console.error', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    // sites-available 只读：写盘段 renameSync 必抛，回滚首项（无 bak 可恢复）也必失败 → 触发守护日志
    chmodSync(sitesAvailable, 0o555);
    const { runner } = fakeRunner();
    const sinkLines: string[] = [];
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled }, (line) => sinkLines.push(line));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let caught: unknown;
    let errCalls = -1;
    try {
      await nginx.removeSite('x');
    } catch (error) {
      caught = error;
    } finally {
      errCalls = errSpy.mock.calls.length;
      errSpy.mockRestore();
      chmodSync(sitesAvailable, 0o755);
    }

    // 原始错误照抛（EACCES），失败行进注入 sink、零裸 console.error
    expect((caught as Error).message).toMatch(/EACCES|permission denied/i);
    expect(sinkLines.length).toBeGreaterThan(0);
    expect(sinkLines[0]).toContain('回滚');
    expect(errCalls).toBe(0);
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toBe('SITE');
  });

  it('缺省 sink（不传）：守护失败行仍上 console.error（T2#4 loadConfig 同款缺省口径）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    chmodSync(sitesAvailable, 0o555);
    const { runner } = fakeRunner();
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let errLines = 0;
    try {
      await expect(nginx.removeSite('x')).rejects.toThrow();
    } finally {
      errLines = errSpy.mock.calls.length;
      errSpy.mockRestore();
      chmodSync(sitesAvailable, 0o755);
    }
    expect(errLines).toBeGreaterThan(0);
  });
});

describe('core/nginx 成功路径备份清理守护（M3 递延 #8）', () => {
  it('removeSite 成功路径末尾 unlinkSync(bak) 失败不抛（站点已删+reload 已成），失败行进 sink', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'SITE', 'utf-8');
    // reload 成功后把目录改只读 → 末尾 unlinkSync(.bak) 必抛 EACCES（守护目标）
    const { runner } = fakeRunner((_cmd, args) => {
      if (args[0] === '-s') chmodSync(sitesAvailable, 0o555);
      return { code: 0, stdout: '', stderr: '' };
    });
    const sinkLines: string[] = [];
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled }, (line) => sinkLines.push(line));

    try {
      // 关键断言：resolve 而非 reject——清理失败不得推翻已成功的删除
      await expect(nginx.removeSite('x')).resolves.toBeUndefined();
    } finally {
      chmodSync(sitesAvailable, 0o755);
    }

    // 站点确实已删（conf 已挪走）、清理失败进 sink 有迹可查
    expect(existsSync(join(sitesAvailable, 'deploy-cli-x.conf'))).toBe(false);
    expect(sinkLines.length).toBeGreaterThan(0);
    expect(sinkLines[0]).toContain('.bak');
  });

  it('writeSite 同款末尾 unlinkSync(bak) 失败不抛（applySite 已生效+reload 已成，triage 注历史同款）', async () => {
    const { sitesAvailable, sitesEnabled } = tmpNginxDirs();
    writeFileSync(join(sitesAvailable, 'deploy-cli-x.conf'), 'OLD', 'utf-8');
    const { runner } = fakeRunner((_cmd, args) => {
      if (args[0] === '-s') chmodSync(sitesAvailable, 0o555);
      return { code: 0, stdout: '', stderr: '' };
    });
    const sinkLines: string[] = [];
    const nginx = createNginx(runner, { sitesAvailable, sitesEnabled }, (line) => sinkLines.push(line));

    try {
      await expect(nginx.applySite(STATIC_SPEC)).resolves.toBeUndefined();
    } finally {
      chmodSync(sitesAvailable, 0o755);
    }
    expect(readConf(sitesAvailable, 'deploy-cli-x.conf')).toContain('server_name example.com');
    expect(sinkLines.length).toBeGreaterThan(0);
  });
});
