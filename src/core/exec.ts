import { spawn } from 'node:child_process';

/** 子进程执行结果（非零退出码不抛异常，通过 code 返回） */
export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}

export type Runner = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

/**
 * stderr 摘要（失败信息用）：优先命中 /error|fatal|failed/i 的行（至多尾 3 条），无命中取尾部 3 行。
 * docker compose / nginx 等工具把进度打在 stderr 前部，取前部会挤掉真错误行（M1-T5 评审修复，R12 同缺陷同修）。
 */
export function stderrSummary(stderr: string): string {
  const lines = stderr
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '');
  const errors = lines.filter((line) => /error|fatal|failed/i.test(line));
  return (errors.length > 0 ? errors.slice(-3) : lines.slice(-3)).join(' ');
}

/** 仅 spawn 失败（ENOENT）与超时抛出 */
export class ExecError extends Error {
  readonly result: ExecResult;

  constructor(message: string, result: ExecResult) {
    super(message);
    this.name = 'ExecError';
    this.result = result;
  }
}

/** 超时 SIGTERM 后等待子进程退出的宽限时长，超过则 SIGKILL */
const KILL_GRACE_MS = 3000;

/** 按 \n 切行缓冲，结束时补发无结尾换行的残行 */
function createLineBuffer(
  stream: 'stdout' | 'stderr',
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void,
) {
  let buffer = '';
  let text = '';
  /** 回调抛异常跳过该次调用即可，不得影响数据捕获与后续行回调 */
  const emit = (line: string): void => {
    try {
      onLine?.(line, stream);
    } catch {
      // 忽略回调自身异常
    }
  };
  return {
    push(chunk: string): void {
      text += chunk;
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        emit(line);
        index = buffer.indexOf('\n');
      }
    },
    /** flush 残行并返回累计全文 */
    flush(): string {
      if (buffer.length > 0) {
        emit(buffer);
        buffer = '';
      }
      return text;
    },
  };
}

/** 执行命令并捕获退出码与输出 */
export async function run(cmd: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const cmdLine = [cmd, ...args].join(' ');
  return new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const out = createLineBuffer('stdout', opts.onLine);
    const err = createLineBuffer('stderr', opts.onLine);

    let settled = false;
    let timedOut = false;
    let timeoutNote = '';
    let killTimer: NodeJS.Timeout | undefined;
    const timeoutTimer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          timeoutNote = `timeout: ${cmdLine}\n`;
          child.kill('SIGTERM');
          killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
        }, opts.timeoutMs)
      : undefined;

    child.stdout?.setEncoding('utf-8');
    child.stderr?.setEncoding('utf-8');
    child.stdout?.on('data', (chunk: string) => out.push(chunk));
    child.stderr?.on('data', (chunk: string) => err.push(chunk));

    child.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      const message = `spawn 失败: ${cmdLine}: ${error.message}`;
      reject(new ExecError(message, { code: 127, stdout: out.flush(), stderr: `${message}\n` }));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      const stderr = err.flush();
      const result: ExecResult = {
        code: code ?? (timedOut ? 124 : 1),
        stdout: out.flush(),
        stderr: stderr + timeoutNote,
      };
      if (timedOut) {
        // 超时消息附 stderr 摘要（终审 M1：纯 `timeout: <cmd>` 丢掉子进程 stderr，排查无线索）；
        // 摘要只取真实捕获的 stderr，不含上面追加的 timeoutNote，避免消息里 timeout 行自我重复
        const summary = stderrSummary(stderr);
        reject(new ExecError(`timeout: ${cmdLine}${summary ? `: ${summary}` : ''}`, result));
        return;
      }
      resolve(result);
    });
  });
}
