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
      if (cmd === 'acme.sh' || cmd === 'certbot') throw enoent(cmd);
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
});
