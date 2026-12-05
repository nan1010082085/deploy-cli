import { ref, type Ref } from 'vue';
import { loadConfig } from '../../core/config';
import { createTunnelManager, type TunnelManager } from '../../core/tunnel';
import type { AppConfig, TunnelState } from '../../types';
import { useLogs } from './useLogs';

export interface UseTunnelsOpts {
  /** 配置读取（默认 loadConfig；测试注入）——操作时重读（R24），非创建时快照 */
  load?: () => AppConfig;
  /** 隧道管理器（默认 createTunnelManager(load)——manager 持 loader 操作时重读；测试注入） */
  manager?: TunnelManager;
}

export interface UseTunnelsReturn {
  /** 隧道状态行（TunnelsPanel 的 ViewModel） */
  readonly tunnels: Ref<TunnelState[]>;
  /** 启动命名隧道（旧 useTunnels.start 语义：缺服务器/重复启动记日志不启动，失败记 error 行；T7#3：连接建立期重复调用只 warn 不建双连接） */
  start(name: string): Promise<void>;
  /** 停止命名隧道（无条件记「已停止」——v0.1.0 等价） */
  stop(name: string): void;
  /** 启动全部未运行隧道（旧 TunnelPanel a 键） */
  startAll(): Promise<void>;
  /** 自动启动 autoStart 隧道（启动入口；App 挂载即跑——v0.1.0 onMounted 等价） */
  autoStart(): Promise<void>;
  /** 退出清理：停全部隧道（q 干净退出） */
  cleanup(): void;
  /** 行刷新（R25）：manager.states() 重读——会话内 config.json 新增隧道后切面板即可见（缺的只是触发点） */
  refresh(): void;
}

/**
 * Tunnels 面板数据面（M2-T7，自 v0.1.0 useTunnels 迁移）：core/tunnel 事件 → 响应式行 + 全局日志。
 * - manager log 事件 → useLogs（旧 onLog 归宿）；stopped 事件（SSH 断开/错误）→ 行转 error 带原因。
 * - 行为基线 = v0.1.0 useTunnels；两处意图行为修正：重复启动只 warn 不误标 error 行、
 *   SSH 断开行不再残留 running（旧实现状态漂移）。
 */
export function useTunnels(opts: UseTunnelsOpts = {}): UseTunnelsReturn {
  const { info, success, warn, error: logError } = useLogs();
  const load = opts.load ?? loadConfig;
  // R24：manager 持 loader（非创建时快照）——start/states/autoStart 操作时重读配置，
  // 会话内新增服务器/隧道即刻可见可启，不需重启 TUI
  const manager = opts.manager ?? createTunnelManager(load);
  const tunnels = ref<TunnelState[]>(manager.states());
  /** 连接建立中的隧道名（T7#3 安全增强：握手窗口内重复按 s 拦截，不建双连接——v0.1.0 继承竞态） */
  const starting = new Set<string>();

  // 事件 relay：log → 全局日志；stopped（SSH 断开/错误）→ 行刷新
  manager.onEvent((event) => {
    if (event.type === 'log') {
      if (event.level === 'info') info(event.message);
      else if (event.level === 'success') success(event.message);
      else if (event.level === 'warn') warn(event.message);
      else logError(event.message);
    } else {
      tunnels.value = manager.states();
    }
  });

  async function start(name: string): Promise<void> {
    // R24：操作时重读配置（对齐 useProjects/useDeployRun 模式）——创建时一次性快照会在
    // 会话内 config.json 新增隧道后过期（start 静默 no-op，需重启 TUI）
    const config = load();
    const tunnel = config.tunnels.find((t) => t.name === name);
    if (!tunnel) return; // v0.1.0 等价：未知隧道静默
    const server = config.servers.find((s) => s.name === tunnel.server);
    if (!server) {
      logError(`找不到服务器: ${tunnel.server}`);
      return;
    }
    if (manager.status(name) === 'running') {
      warn(`隧道 "${name}" 已在运行`);
      return;
    }
    if (starting.has(name)) {
      // T7#3：连接建立期重复按 s 只 warn 不二次连接（v0.1.0 继承竞态：会开双 SSH 连接）
      warn(`隧道 "${name}" 正在连接中`);
      return;
    }
    const row = tunnels.value.find((t) => t.name === name);
    if (row) row.status = 'running'; // 乐观置运行（v0.1.0 等价）
    starting.add(name);
    try {
      await manager.start(name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logError(`隧道 "${name}" 启动失败: ${message}`);
    } finally {
      starting.delete(name);
    }
    tunnels.value = manager.states();
  }

  function stop(name: string): void {
    manager.stop(name);
    tunnels.value = manager.states();
    info(`隧道 "${name}" 已停止`);
  }

  async function startAll(): Promise<void> {
    for (const t of tunnels.value) {
      if (t.status === 'running') continue;
      await start(t.name);
    }
  }

  async function autoStart(): Promise<void> {
    await manager.autoStart();
    tunnels.value = manager.states();
  }

  function cleanup(): void {
    manager.stopAll();
  }

  function refresh(): void {
    // R25：states() 操作时重读（R24），此触发点供 App 面板切换调用——会话内新增隧道即刻可见
    tunnels.value = manager.states();
  }

  return { tunnels, start, stop, startAll, autoStart, cleanup, refresh };
}
