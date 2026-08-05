import { createServer, type Server as NetServer } from 'net';
import { readFileSync } from 'fs';
import { Client } from 'ssh2';
import { expandPath } from './config';
import type { AppConfig, ServerConfig, TunnelConfig, TunnelState } from '../types';

const activeTunnels = new Map<string, { server: NetServer; conn: Client }>();

/** 读取私钥文件内容 */
function readPrivateKey(keyPath: string): string {
  const expanded = expandPath(keyPath);
  return readFileSync(expanded, 'utf-8');
}

/** 建立 SSH 连接 */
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
    conn.on('ready', () => { clearTimeout(timer); resolve(conn); });
    conn.on('error', (err) => { clearTimeout(timer); reject(err); });
    conn.connect(config);
  });
}

/** 启动隧道 */
export async function startTunnel(
  tunnel: TunnelConfig,
  server: ServerConfig,
  onLog: (level: 'info' | 'success' | 'warn' | 'error', msg: string) => void,
): Promise<void> {
  if (activeTunnels.has(tunnel.name)) {
    throw new Error(`隧道 "${tunnel.name}" 已在运行`);
  }

  onLog('info', `正在连接 ${server.host}...`);
  const conn = await createSSHConn(server);
  onLog('info', `SSH 已连接 ${server.username}@${server.host}`);

  const netServer = createServer((socket) => {
    conn.forwardOut(
      socket.remoteAddress || '127.0.0.1',
      socket.remotePort || 0,
      tunnel.remoteHost,
      tunnel.remotePort,
      (err, stream) => {
        if (err) { socket.destroy(); return; }
        socket.pipe(stream);
        stream.pipe(socket);
        socket.on('error', () => stream.end());
        socket.on('close', () => stream.end());
        stream.on('error', () => socket.destroy());
        stream.on('close', () => socket.destroy());
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    netServer.on('error', reject);
    netServer.listen(tunnel.localPort, '127.0.0.1', resolve);
  });

  conn.on('close', () => {
    if (activeTunnels.has(tunnel.name)) {
      stopTunnel(tunnel.name);
      onLog('warn', `隧道 "${tunnel.name}" SSH 连接断开`);
    }
  });
  conn.on('error', () => {
    if (activeTunnels.has(tunnel.name)) {
      stopTunnel(tunnel.name);
      onLog('error', `隧道 "${tunnel.name}" SSH 错误`);
    }
  });

  activeTunnels.set(tunnel.name, { server: netServer, conn });
  onLog('success', `隧道 "${tunnel.name}" 已启动: localhost:${tunnel.localPort} -> ${tunnel.remoteHost}:${tunnel.remotePort}`);
}

/** 停止隧道 */
export function stopTunnel(name: string): void {
  const active = activeTunnels.get(name);
  if (!active) return;
  active.server.close();
  active.conn.end();
  activeTunnels.delete(name);
}

/** 查询隧道运行状态 */
export function getTunnelStatus(name: string): 'running' | 'stopped' {
  return activeTunnels.has(name) ? 'running' : 'stopped';
}

/** 停止所有隧道 */
export function stopAllTunnels(): void {
  for (const name of activeTunnels.keys()) {
    stopTunnel(name);
  }
}

/** 从配置生成隧道状态列表 */
export function buildTunnelStates(config: AppConfig): TunnelState[] {
  return config.tunnels.map((t) => ({
    name: t.name,
    server: t.server,
    localPort: t.localPort,
    remoteHost: t.remoteHost,
    remotePort: t.remotePort,
    autoStart: t.autoStart,
    status: getTunnelStatus(t.name),
  }));
}
