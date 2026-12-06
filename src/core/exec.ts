import { spawn, execFileSync } from 'node:child_process';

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
  /** 成功时 stderr 回放缓冲（polish #3）：exit 0 且 stderr 非空时把 stderr 末几行以 warn 级交此 sink（缺省 console.warn） */
  warnSink?: (message: string) => void;
  /** 中止信号（polish #7，只增不破）：abort 后杀进程树并以 code 130 resolve（不抛）；供日志跟随等长连场景停止 */
  signal?: AbortSignal;
}

export type Runner = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

/**
 * stderr 摘要（失败信息用）：优先命中 /error|fatal|failed|emerg|alert|crit/i 的行（至多尾 3 条），无命中取尾部 3 行。
 * docker compose / nginx 等工具把进度打在 stderr 前部，取前部会挤掉真错误行（M1-T5 评审修复，R12 同缺陷同修）；
 * nginx 的 [emerg]/[alert]/[crit] 级别行同为错误行（M2-T2 #1 匹配集补齐）。
 */
export function stderrSummary(stderr: string): string {
  const lines = stderr
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '');
  const errors = lines.filter((line) => /error|fatal|failed|emerg|alert|crit/i.test(line));
  return (errors.length > 0 ? errors.slice(-3) : lines.slice(-3)).join(' ');
}

/**
 * 失败信息统一文案模板（M2-T2 #2 壳统一）：命令原文 + exit 码 + stderr 摘要（无输出时注明）。
 * docker.ts（execFailureMessage 复用/再导出）与 nginx.ts（execFailure 包裹 ExecError）共用本模板，R12 同口径。
 */
export function execFailureMessage(cmd: string, args: string[], result: ExecResult): string {
  const summary = stderrSummary(result.stderr);
  return `命令失败: ${[cmd, ...args].join(' ')}（exit ${result.code}）${summary ? `: ${summary}` : '（stderr 无输出）'}`;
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

/** pid 的全部后代进程（ps pid/ppid 祖先链）；ps 不可用时退化为空数组（只杀直接子进程，F8 尽力而为） */
function descendantPids(pid: number): number[] {
  let table: string;
  try {
    table = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf-8' });
  } catch {
    return [];
  }
  const childrenOf = new Map<number, number[]>();
  for (const line of table.split('\n')) {
    const [p, pp] = line.trim().split(/\s+/);
    const child = Number(p);
    const parent = Number(pp);
    if (!Number.isInteger(child) || !Number.isInteger(parent)) continue;
    const list = childrenOf.get(parent);
    if (list) list.push(child);
    else childrenOf.set(parent, [child]);
  }
  const out: number[] = [];
  const seen = new Set<number>([pid]);
  const queue = [pid];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) break;
    for (const child of childrenOf.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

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

    /** 超时终止整个进程树（F8）：bash -c 钩子/构建的孙进程随子进程一并 SIGTERM/SIGKILL，避免孤儿继续跑 */
    const killTree = (signal: NodeJS.Signals): void => {
      if (child.pid !== undefined) {
        for (const pid of descendantPids(child.pid)) {
          try {
            process.kill(pid, signal);
          } catch {
            // 进程已退出
          }
        }
      }
      try {
        child.kill(signal);
      } catch {
        // 进程已退出
      }
    };

    let settled = false;
    let timedOut = false;
    let timeoutNote = '';
    let killTimer: NodeJS.Timeout | undefined;
    const timeoutTimer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          timeoutNote = `timeout: ${cmdLine}\n`;
          killTree('SIGTERM');
          killTimer = setTimeout(() => killTree('SIGKILL'), KILL_GRACE_MS);
        }, opts.timeoutMs)
      : undefined;

    // polish #7：signal abort = 主动停止（用户动作，非错误）——杀进程树，close 时以 code 130 resolve（不抛）
    let aborted = false;
    let abortKillTimer: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      if (settled) return;
      aborted = true;
      killTree('SIGTERM');
      abortKillTimer = setTimeout(() => killTree('SIGKILL'), KILL_GRACE_MS);
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.setEncoding('utf-8');
    child.stderr?.setEncoding('utf-8');
    child.stdout?.on('data', (chunk: string) => out.push(chunk));
    child.stderr?.on('data', (chunk: string) => err.push(chunk));

    child.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      clearTimeout(abortKillTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      const message = `spawn 失败: ${cmdLine}: ${error.message}`;
      reject(new ExecError(message, { code: 127, stdout: out.flush(), stderr: `${message}\n` }));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      clearTimeout(abortKillTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      const stderr = err.flush();
      const result: ExecResult = {
        code: code ?? (timedOut ? 124 : aborted ? 130 : 1),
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
      // polish #3：成功时 stderr 回放——exit 0 且 stderr 非空时把末几行以 warn 级交 sink（缺省 console.warn），
      // 不改返回结构（stdout/stderr 原样保留）；失败路径不走此通道（stderr 摘要已在失败信息里）
      if (!aborted && result.code === 0) {
        const summary = stderrSummary(stderr);
        if (summary !== '') {
          (opts.warnSink ?? console.warn)(`命令 stderr（exit 0）: ${cmdLine}: ${summary}`);
        }
      }
      resolve(result);
    });
  });
}
