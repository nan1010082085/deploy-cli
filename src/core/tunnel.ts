import { createServer, type Server as NetServer } from 'net';
import { readFileSync } from 'fs';
import { Client } from 'ssh2';
import { expandPath } from './config';
import type { AppConfig, ServerConfig, TunnelState } from '../types';

/**
 * SSH 隧道管理器（M2-T7 自 src/lib/tunnel.ts 迁移，行为等价为先）。
 * - v0.1.0 模块级单例（activeTunnels + 自由函数）→ createTunnelManager(config) 工厂：
 *   start/stop/events（plan Interfaces），可多实例、可注入测试（ssh2 mock，禁真连接）。
 * - 行为基线 = lib/tunnel.ts（连接/转发/停隧道）+ useTunnels 行语义（失败/断开留 error 行+原因）。
 */

/** 隧道运行状态（getTunnelStatus 等价；states() 行另有 error 态） */
export type TunnelStatus = 'running' | 'stopped';

/** 管理器事件：log=旧 onLog 日志流；stopped=SSH 断开/错误触发的非预期停隧道（手动 stop 不发事件） */
export type TunnelEvent =
  | { type: 'log'; level: 'info' | 'success' | 'warn' | 'error'; message: string }
  | { type: 'stopped'; name: string; reason: 'disconnect' | 'error' };

export interface TunnelManager {
  /** 启动命名隧道：未找到/已在运行/找不到服务器/连接失败均抛错；进度经 log 事件 */
  start(name: string): Promise<void>;
  /** 停止命名隧道（未运行=no-op，与 v0.1.0 stopTunnel 等价） */
  stop(name: string): void;
  /** 停止全部隧道（退出清理） */
  stopAll(): void;
  /** 查询运行状态（activeTunnels 真值） */
  status(name: string): TunnelStatus;
  /** 配置→状态行（buildTunnelStates 等价 + 失败/断开原因行） */
  states(): TunnelState[];
  /** 自动启动：顺序启动全部 autoStart 隧道；运行中跳过；单个失败记 error 日志后继续 */
  autoStart(): Promise<void>;
  /** 事件订阅（返回取消函数） */
  onEvent(handler: (event: TunnelEvent) => void): () => void;
}

/** 读取私钥文件内容（v0.1.0 readPrivateKey 迁移：~ 展开后读盘） */
function readPrivateKey(keyPath: string): string {
  const expanded = expandPath(keyPath);
  return readFileSync(expanded, 'utf-8');
}

/** 建立 SSH 连接（v0.1.0 createSSHConn 迁移：readyTimeout 10s + 12s 整体超时） */
function createSSHConn(server: ServerConfig): Promise<Client> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    const config: Record<string, unknown> = {
      host: server.host,
      port: server.port,
      username: server.username,
      readyTimeout: 10_000,
    };
    if (server.privateKey) {
      config.privateKey = readPrivateKey(server.privateKey);
    } else if (server.password) {
      config.password = server.password;
    }
    const timer = setTimeout(() => reject(new Error('SSH 连接超时')), 12_000);
    conn.on('ready', () => {
      clearTimeout(timer);
      resolve(conn);
    });
    conn.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
    conn.connect(config);
  });
}

/** 隧道管理器实现 */
class TunnelManagerImpl implements TunnelManager {
  /** 配置解析（R24：操作时重读——传对象=固定配置，传 getter=每次操作取当前配置，会话内改动即刻生效） */
  private readonly config: () => AppConfig;
  private readonly activeTunnels = new Map<string, { server: NetServer; conn: Client }>();
  /** 失败/断开原因（states() 行 overlay；成功启动/手动停止时清除） */
  private readonly lastError = new Map<string, string>();
  private readonly handlers = new Set<(event: TunnelEvent) => void>();

  constructor(config: AppConfig | (() => AppConfig)) {
    this.config = typeof config === 'function' ? config : () => config;
  }

  private emit(event: TunnelEvent): void {
    for (const handler of [...this.handlers]) handler(event);
  }

  private log(level: 'info' | 'success' | 'warn' | 'error', message: string): void {
    this.emit({ type: 'log', level, message });
  }

  async start(name: string): Promise<void> {
    try {
      await this.startInner(name);
      this.lastError.delete(name);
    } catch (error) {
      this.lastError.set(name, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private async startInner(name: string): Promise<void> {
    const config = this.config(); // R24：操作时重读配置
    const tunnel = config.tunnels.find((t) => t.name === name);
    if (!tunnel) throw new Error(`未找到隧道: ${name}`);
    if (this.activeTunnels.has(name)) throw new Error(`隧道 "${name}" 已在运行`);
    const server = config.servers.find((s) => s.name === tunnel.server);
    if (!server) throw new Error(`找不到服务器: ${tunnel.server}`);

    this.log('info', `正在连接 ${server.host}...`);
    const conn = await createSSHConn(server);
    this.log('info', `SSH 已连接 ${server.username}@${server.host}`);

    const netServer = createServer((socket) => {
      conn.forwardOut(
        socket.remoteAddress || '127.0.0.1',
        socket.remotePort || 0,
        tunnel.remoteHost,
        tunnel.remotePort,
        (err, stream) => {
          if (err) {
            socket.destroy();
            return;
          }
          socket.pipe(stream);
          stream.pipe(socket);
          socket.on('error', () => stream.end());
          socket.on('close', () => stream.end());
          stream.on('error', () => socket.destroy());
          stream.on('close', () => socket.destroy());
        },
      );
    });

    try {
      await new Promise<void>((resolve, reject) => {
        netServer.on('error', reject);
        netServer.listen(tunnel.localPort, '127.0.0.1', resolve);
      });
    } catch (error) {
      // 监听失败（端口占用等）即断 SSH：v0.1.0 泄漏修正（原实现留悬挂连接）
      conn.end();
      throw error;
    }

    conn.on('close', () => {
      if (!this.activeTunnels.has(name)) return;
      this.stop(name);
      this.lastError.set(name, 'SSH 连接断开');
      this.log('warn', `隧道 "${name}" SSH 连接断开`);
      this.emit({ type: 'stopped', name, reason: 'disconnect' });
    });
    conn.on('error', () => {
      if (!this.activeTunnels.has(name)) return;
      this.stop(name);
      this.lastError.set(name, 'SSH 错误');
      this.log('error', `隧道 "${name}" SSH 错误`);
      this.emit({ type: 'stopped', name, reason: 'error' });
    });

    this.activeTunnels.set(name, { server: netServer, conn });
    this.log(
      'success',
      `隧道 "${name}" 已启动: localhost:${tunnel.localPort} -> ${tunnel.remoteHost}:${tunnel.remotePort}`,
    );
  }

  stop(name: string): void {
    const active = this.activeTunnels.get(name);
    if (!active) return;
    active.server.close();
    active.conn.end();
    this.activeTunnels.delete(name);
    this.lastError.delete(name);
  }

  stopAll(): void {
    for (const name of [...this.activeTunnels.keys()]) {
      this.stop(name);
    }
  }

  status(name: string): TunnelStatus {
    return this.activeTunnels.has(name) ? 'running' : 'stopped';
  }

  states(): TunnelState[] {
    return this.config().tunnels.map((t) => { // R24：操作时重读配置
      const running = this.activeTunnels.has(t.name);
      const error = running ? undefined : this.lastError.get(t.name);
      return {
        name: t.name,
        server: t.server,
        localPort: t.localPort,
        remoteHost: t.remoteHost,
        remotePort: t.remotePort,
        autoStart: t.autoStart,
        status: running ? ('running' as const) : error !== undefined ? ('error' as const) : ('stopped' as const),
        message: error,
      };
    });
  }

  async autoStart(): Promise<void> {
    for (const tunnel of this.config().tunnels) { // R24：操作时重读配置
      if (!tunnel.autoStart) continue;
      if (this.activeTunnels.has(tunnel.name)) continue;
      try {
        await this.start(tunnel.name);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log('error', `隧道 "${tunnel.name}" 启动失败: ${message}`);
      }
    }
  }

  onEvent(handler: (event: TunnelEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
}

/** 创建隧道管理器（ssh2 隧道沿用 v0.1.0 逻辑重构——spec 6.2 core/tunnel.ts；
 *  config 传 getter 时操作时重读配置（R24），传对象时为固定配置） */
export function createTunnelManager(config: AppConfig | (() => AppConfig)): TunnelManager {
  return new TunnelManagerImpl(config);
}
