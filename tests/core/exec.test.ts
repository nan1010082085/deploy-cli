import { describe, it, expect } from 'vitest';
import { run, ExecError } from '../../src/core/exec';

describe('core/exec', () => {
  it('run 捕获退出码与输出', async () => {
    const fail = await run('node', ['-e', 'process.exit(3)']);
    expect(fail.code).toBe(3);

    const ok = await run('node', ['-e', 'console.log("hi")']);
    expect(ok.code).toBe(0);
    expect(ok.stdout.trim()).toBe('hi');
  });

  it('onLine 按行回调且不丢行', async () => {
    const lines: string[] = [];
    const streams: string[] = [];
    const result = await run('node', ['-e', 'for (let i = 0; i < 5; i++) console.log("line" + i)'], {
      onLine: (line, stream) => {
        lines.push(line);
        streams.push(stream);
      },
    });
    expect(result.code).toBe(0);
    expect(lines).toEqual(['line0', 'line1', 'line2', 'line3', 'line4']);
    expect(streams).toEqual(['stdout', 'stdout', 'stdout', 'stdout', 'stdout']);
  });

  it('无结尾换行的输出在结束时补发', async () => {
    const lines: string[] = [];
    await run('node', ['-e', 'process.stdout.write("abc")'], {
      onLine: (line) => {
        lines.push(line);
      },
    });
    expect(lines).toEqual(['abc']);
  });

  it('超时抛 ExecError 且杀掉子进程', async () => {
    const err = await run('node', ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 200 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExecError);
    const execErr = err as ExecError;
    expect(execErr.message).toContain('timeout');
    expect(execErr.result.stderr).toContain('timeout');
  });

  it('spawn 不存在的命令抛 ExecError', async () => {
    const err = await run('deploy-cli-test-definitely-not-a-command', []).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExecError);
    const execErr = err as ExecError;
    expect(execErr.message).toContain('deploy-cli-test-definitely-not-a-command');
    expect(execErr.result.stderr.length).toBeGreaterThan(0);
  });
});
