import { ref, type Ref } from 'vue';
import { run, type Runner } from '../../core/exec';
import type { LogEntry } from '../../types';

/** core 流式输出流标签（与 core/exec 的 onLine 回调口径一致） */
export type LogStream = 'stdout' | 'stderr';

/** 日志列表上限（T4#4 递延项）：超出环形截断最旧行，防长会话无界增长 */
export const LOGS_LIMIT = 2000;

/** 全局日志条目（响应式列表，单例） */
const entries = ref<LogEntry[]>([]);

function now(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export interface UseLogsReturn {
  /** 全局日志列表（响应式；OutputPanel 的 ViewModel） */
  readonly logs: Ref<LogEntry[]>;
  log(level: LogEntry['level'], message: string): void;
  info(message: string): void;
  success(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  /**
   * core 流式行 sink（M2-T2 #3 的 sink 归宿）：stderr 行走 error 级、stdout 行走 info 级。
   * 供 composables→core 的 onLine 回调直接接入（`onLine: pushLine`）。
   */
  pushLine(line: string, stream?: LogStream): void;
  clear(): void;
}

/**
 * 全局日志 store（单例）：core 事件 → 响应式列表，供 OutputPanel 渲染。
 * 同一 App 内多处 useLogs() 拿到同一份列表。
 */
export function useLogs(): UseLogsReturn {
  const log = (level: LogEntry['level'], message: string): void => {
    entries.value.push({ time: now(), level, message });
    // 环形截断（T4#4）：只丢最旧行，尾部最新日志恒在
    if (entries.value.length > LOGS_LIMIT) entries.value.splice(0, entries.value.length - LOGS_LIMIT);
  };
  return {
    logs: entries,
    log,
    info: (message) => log('info', message),
    success: (message) => log('success', message),
    warn: (message) => log('warn', message),
    error: (message) => log('error', message),
    pushLine: (line, stream = 'stdout') => log(stream === 'stderr' ? 'error' : 'info', line),
    clear: () => {
      entries.value = [];
    },
  };
}

/**
 * TUI 侧 Runner（polish #3 接线）：core run() 成功 stderr 回放接 useLogs.warn（warn 级进 Output 面板），
 * 防缺省 console.warn 打穿 TUI 画面；调用级显式 warnSink 优先（只增不破）。
 */
export function logsRunner(): Runner {
  const { warn } = useLogs();
  return (cmd, args, o) => run(cmd, args, { ...o, warnSink: o?.warnSink ?? warn });
}
