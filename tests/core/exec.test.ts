import { describe, it, expect } from 'vitest';
import { run, stderrSummary, execFailureMessage, ExecError } from '../../src/core/exec';

describe('core/exec', () => {
  it('stderrSummary 匹配集含 emerg/alert/crit（M2-T2 #1）', () => {
    expect(stderrSummary(['p1', 'p2', 'nginx: [emerg] unexpected end of file', 'p4'].join('\n'))).toBe(
      'nginx: [emerg] unexpected end of file',
    );
    expect(stderrSummary('x\n[alert] configuration change requires reload\ny')).toBe(
      '[alert] configuration change requires reload',
    );
    expect(stderrSummary('x\n[crit] ssl handshake rejected\ny')).toBe('[crit] ssl handshake rejected');
  });

  it('execFailureMessage 统一文案模板：命令原文+exit+stderr 摘要（M2-T2 #2）', () => {
    expect(execFailureMessage('nginx', ['-t'], { code: 1, stdout: '', stderr: 'oops\n' })).toBe(
      '命令失败: nginx -t（exit 1）: oops',
    );
    expect(execFailureMessage('nginx', ['-t'], { code: 1, stdout: '', stderr: '' })).toBe(
      '命令失败: nginx -t（exit 1）（stderr 无输出）',
    );
  });

  it('超时退出码映射 124（ExecError.result.code，F11 补测）', async () => {
    const err = await run('node', ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 200 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExecError);
    expect((err as ExecError).result.code).toBe(124);
  });

  it('超时杀进程组：孙进程一并终止不成孤儿（F8）', async () => {
    let grandchild = 0;
    const err = await run('sh', ['-c', 'sleep 30 & echo pid:$!; wait'], {
      timeoutMs: 500,
      onLine: (line) => {
        const match = line.match(/^pid:(\d+)$/);
        if (match) grandchild = Number(match[1]);
      },
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ExecError);
    expect(grandchild).toBeGreaterThan(0);
    // 组杀后 sleep 孙进程应已退出（轮询至多 2s）
    let alive = true;
    for (let i = 0; i < 40 && alive; i++) {
      try {
        process.kill(grandchild, 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });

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
