import { ref, type Ref } from 'vue';
import { startTunnel, stopTunnel, stopAllTunnels, buildTunnelStates } from '../lib/tunnel';
import type { AppConfig, TunnelState, LogEntry } from '../types';

export function useTunnels(config: AppConfig, logs: Ref<LogEntry[]>) {
  const tunnels = ref<TunnelState[]>(buildTunnelStates(config));
  const starting = ref<Set<string>>(new Set());

  function log(level: LogEntry['level'], message: string) {
    logs.value.push({
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      level,
      message,
    });
  }

  async function start(name: string) {
    const tunnel = config.tunnels.find((t) => t.name === name);
    if (!tunnel) return;
    const server = config.servers.find((s) => s.name === tunnel.server);
    if (!server) {
      log('error', `找不到服务器: ${tunnel.server}`);
      return;
    }

    starting.value.add(name);
    const state = tunnels.value.find((t) => t.name === name);
    if (state) state.status = 'running';

    try {
      await startTunnel(tunnel, server, log);
      const s = tunnels.value.find((t) => t.name === name);
      if (s) { s.status = 'running'; s.message = undefined; }
    } catch (e) {
      const s = tunnels.value.find((t) => t.name === name);
      if (s) { s.status = 'error'; s.message = (e as Error).message; }
      log('error', `隧道 "${name}" 启动失败: ${(e as Error).message}`);
    } finally {
      starting.value.delete(name);
    }
  }

  function stop(name: string) {
    stopTunnel(name);
    const s = tunnels.value.find((t) => t.name === name);
    if (s) s.status = 'stopped';
    log('info', `隧道 "${name}" 已停止`);
  }

  async function startAll() {
    for (const t of config.tunnels) {
      if (getTunnelRunning(t.name)) continue;
      await start(t.name);
    }
  }

  function getTunnelRunning(name: string): boolean {
    return tunnels.value.find((t) => t.name === name)?.status === 'running';
  }

  function cleanup() {
    stopAllTunnels();
  }

  async function autoStart() {
    for (const t of config.tunnels) {
      if (t.autoStart) {
        await start(t.name);
      }
    }
  }

  return { tunnels, starting, start, stop, startAll, autoStart, cleanup };
}
