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

  it('超时失败信息含 stderr 摘要（终审 M1：不丢子进程 stderr）', async () => {
    const err = await run(
      'node',
      ['-e', 'process.stderr.write("fatal: remote hung up\\n"); setTimeout(() => {}, 60000)'],
      { timeoutMs: 200 },
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExecError);
    const execErr = err as ExecError;
    expect(execErr.message).toContain('timeout');
    expect(execErr.message).toContain('fatal: remote hung up');
  });

  it('超时但 stderr 无输出时消息不带空摘要尾巴', async () => {
    const err = await run('node', ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 200 }).then(
      () => null,
      (e: unknown) => e,
    );
    const execErr = err as ExecError;
    // 无 stderr → 消息保持纯 timeout 行，不追加空摘要
    expect(execErr.message).toBe('timeout: node -e setTimeout(() => {}, 60000)');
  });

  it('onLine 回调抛异常不崩且不吞数据', async () => {
    const lines: string[] = [];
    // 单次 write 保证同行缓冲一次性到达，首行回调即抛
    const result = await run('node', ['-e', 'process.stdout.write("a\\nb\\nc\\n")'], {
      onLine: (line) => {
        lines.push(line);
        if (line === 'a') throw new Error('callback boom');
      },
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('a\nb\nc\n');
    expect(lines).toEqual(['a', 'b', 'c']);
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
