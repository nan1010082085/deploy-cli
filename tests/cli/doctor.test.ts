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
