import { describe, it, expect } from 'vitest';
import { doctor } from '../../src/cli/commands/doctor';
import { ExecError, type Runner } from '../../src/core/exec';

function enoent(cmd: string): ExecError {
  return new ExecError(`spawn 失败: ${cmd}: spawn ENOENT`, {
    code: 127,
    stdout: '',
    stderr: `spawn ENOENT: ${cmd}`,
  });
}

describe('cli/doctor', () => {
  it('缺 docker 时退出码 1 且提示', async () => {
    const lines: string[] = [];
    const runner: Runner = async (cmd) => {
      if (cmd === 'docker') throw enoent(cmd);
      return { code: 0, stdout: '', stderr: '' };
    };
    const code = await doctor({
      runner,
      log: (line) => lines.push(line),
      canWrite: () => true,
    });
    expect(code).toBe(1);
    const output = lines.join('\n');
    expect(output).toContain('docker');
  });

  it('probe 取流偏好：失败优先 stderr，成功取 stdout', async () => {
    const lines: string[] = [];
    const runner: Runner = async (cmd) => {
      if (cmd === 'nginx') return { code: 1, stdout: 'nginx stdout 版本', stderr: 'nginx: emerg 失败详情' };
      if (cmd === 'docker') return { code: 0, stdout: 'Docker version 27.0', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const code = await doctor({
      runner,
      log: (line) => lines.push(line),
      canWrite: () => true,
    });
    expect(code).toBe(1);
    const output = lines.join('\n');
    expect(output).toContain('nginx: emerg 失败详情');
    expect(output).not.toContain('nginx stdout 版本');
    expect(output).toContain('Docker version 27.0');
  });

  it('probe 调 runner 传 timeoutMs 防卡死', async () => {
    const seen: Array<{ cmd: string; timeoutMs?: number }> = [];
    const runner: Runner = async (cmd, _args, opts) => {
      seen.push({ cmd, timeoutMs: opts?.timeoutMs });
      return { code: 0, stdout: '', stderr: '' };
    };
    await doctor({ runner, log: () => {}, canWrite: () => true });
    expect(seen.length).toBeGreaterThanOrEqual(4);
    expect(seen.every((s) => s.timeoutMs === 10_000)).toBe(true);
  });

  it('齐全时退出码 0 且缺 acme/certbot 仅警告', async () => {
    const lines: string[] = [];
    const runner: Runner = async (cmd) => {
      // acme.sh/certbot 探测走 sh（与 requestCert 同款），均返回非零=缺席
      if (cmd === 'sh') return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const code = await doctor({
      runner,
      log: (line) => lines.push(line),
      canWrite: () => true,
    });
    expect(code).toBe(0);
    const output = lines.join('\n');
    expect(output).toContain('警告');
    expect(output).toMatch(/acme\.sh|certbot/);
  });

  it('证书探测对齐 requestCert 实际路径 /root/.acme.sh（F1 假警告回归）', async () => {
    const lines: string[] = [];
    const runner: Runner = async (cmd, args) => {
      // 生产机实证场景：acme.sh 在 /root/.acme.sh（requestCert 会用），旧 doctor 探 PATH 报假警告
      if (cmd === 'sh' && args[1]?.includes('/root/.acme.sh/acme.sh')) return { code: 0, stdout: '', stderr: '' };
      if (cmd === 'sh') return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const code = await doctor({ runner, log: (line) => lines.push(line), canWrite: () => true });
    const output = lines.join('\n');
    expect(code).toBe(0);
    expect(output).toContain('证书工具可用');
    expect(output).toContain('/root/.acme.sh/acme.sh');
    expect(output).not.toContain('未检测到');
  });

  it('PATH 上的 acme.sh 不算数：只认 requestCert 实际会用的路径（F1 对齐）', async () => {
    const lines: string[] = [];
    const runner: Runner = async (cmd) => {
      if (cmd === 'acme.sh') return { code: 0, stdout: 'acme.sh 3.0', stderr: '' }; // PATH 假绿
      if (cmd === 'sh') return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const code = await doctor({ runner, log: (line) => lines.push(line), canWrite: () => true });
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('警告'); // requestCert 在该环境会失败，doctor 同口径警告
  });

  it('写权限检查对齐 resolveNginxPaths：sites 布局补查 sites-enabled（F2 漏检回归）', async () => {
    const checked: string[] = [];
    const lines: string[] = [];
    const code = await doctor({
      runner: async () => ({ code: 0, stdout: '', stderr: '' }),
      log: (line) => lines.push(line),
      canWrite: (path) => {
        checked.push(path);
        return true;
      },
      exists: (path) => path === '/etc/nginx/sites-available' || path === '/etc/nginx/sites-enabled',
    });
    expect(code).toBe(0);
    expect(checked).toContain('/etc/nginx/sites-available');
    expect(checked).toContain('/etc/nginx/sites-enabled');
    expect(lines.join('\n')).toContain('sites-enabled');
  });

  it('conf.d 布局（生产机复现）：检查 /etc/nginx/conf.d 而非 sites-available（F2）', async () => {
    const checked: string[] = [];
    const lines: string[] = [];
    const code = await doctor({
      runner: async () => ({ code: 0, stdout: '', stderr: '' }),
      log: (line) => lines.push(line),
      canWrite: (path) => {
        checked.push(path);
        return true;
      },
      exists: (path) => path === '/etc/nginx/conf.d',
    });
    expect(code).toBe(0);
    expect(checked).toEqual(['/etc/nginx/conf.d']);
    expect(lines.join('\n')).not.toContain('sites-available');
  });
});
