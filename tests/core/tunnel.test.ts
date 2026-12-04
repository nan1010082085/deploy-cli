import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer, connect as netConnect, type Socket } from 'net';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
// ---- ssh2 全 mock（禁真连接）：FakeClient 记录 connect 配置、可控 ready/error/close、forwardOut 可测数据面 ----
// 注意：vi.hoisted 提升到 import 初始化之前，块内不得引用任何 import 绑定（EventEmitter 也不行），最小事件器手写
const ssh2Mock = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  type ForwardCb = (err: Error | undefined, stream?: NodeJS.ReadWriteStream) => void;
  class FakeClient {
    static instances: FakeClient[] = [];
    /** 本次连接的结局：ready=连接成功、error=连接失败、hang=无响应（超时用例） */
    static nextOutcome: 'ready' | 'error' | 'hang' = 'ready';
    static nextError: Error = new Error('ECONNREFUSED');
    connectConfig: Record<string, unknown> | undefined;
    ended = false;
    forwardCalls: { srcIP: string; srcPort: number; dstHost: string; dstPort: number }[] = [];
    private handlers = new Map<string, Set<Listener>>();
    on(event: string, listener: Listener): this {
      let set = this.handlers.get(event);
      if (set === undefined) {
        set = new Set();
        this.handlers.set(event, set);
      }
      set.add(listener);
      return this;
    }
    emit(event: string, ...args: unknown[]): boolean {
      for (const listener of this.handlers.get(event) ?? []) listener(...args);
      return true;
    }
    connect(config: Record<string, unknown>): void {
      this.connectConfig = config;
      FakeClient.instances.push(this);
      const outcome = FakeClient.nextOutcome;
      if (outcome === 'ready') queueMicrotask(() => this.emit('ready'));
      else if (outcome === 'error') queueMicrotask(() => this.emit('error', FakeClient.nextError));
    }
    forwardOut(srcIP: string, srcPort: number, dstHost: string, dstPort: number, cb: ForwardCb): void {
      this.forwardCalls.push({ srcIP, srcPort, dstHost, dstPort });
      // PassThrough 当双向流：写入即可在读端观察（数据面断言用）
      void import('node:stream').then(({ PassThrough }) => cb(undefined, new PassThrough()));
    }
    end(): void {
      this.ended = true;
    }
  }
  return { FakeClient };
});
vi.mock('ssh2', () => ({ Client: ssh2Mock.FakeClient }));

import { createTunnelManager } from '../../src/core/tunnel';
import type { AppConfig, ServerConfig, TunnelConfig } from '../../src/types';

const { FakeClient } = ssh2Mock;

/** 取一个空闲端口（bind :0 后释放，供隧道 listen 复用） */
async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (typeof address === 'object' && address !== null) {
        const port = address.port;
        probe.close(() => resolvePort(port));
      } else {
        probe.close(() => reject(new Error('无法获取空闲端口')));
      }
    });
  });
}

function serverConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return { name: 'srv', host: '10.0.0.1', port: 22, username: 'root', password: 'pw', ...overrides };
}

function tunnelConfig(overrides: Partial<TunnelConfig> = {}): TunnelConfig {
  return { name: 't1', server: 'srv', localPort: 0, remoteHost: '127.0.0.1', remotePort: 3306, autoStart: false, ...overrides };
}

function configOf(servers: ServerConfig[], tunnels: TunnelConfig[]): AppConfig {
  return { servers, tunnels, projects: [] };
}

/** 等 microtask 队列排空（FakeClient.connect 的 outcome 落地） */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

/** 收集管理器事件 */
function collect(manager: ReturnType<typeof createTunnelManager>) {
  const events: unknown[] = [];
  manager.onEvent((e) => events.push(e));
  return events;
}

beforeEach(() => {
  FakeClient.instances = [];
  FakeClient.nextOutcome = 'ready';
  FakeClient.nextError = new Error('ECONNREFUSED');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('core/tunnel createTunnelManager 状态机（M2-T7 自 src/lib/tunnel.ts 迁移）', () => {
  it('start 成功：ssh2 connect 配置透传（password）、log 事件三连、status/states 转 running', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf([serverConfig()], [tunnelConfig({ localPort })]),
    );
    const events = collect(manager);

    const pending = manager.start('t1');
    await flushMicrotasks(); // FakeClient → ready
    await pending;

    expect(FakeClient.instances).toHaveLength(1);
    expect(FakeClient.instances[0]!.connectConfig).toMatchObject({
      host: '10.0.0.1',
      port: 22,
      username: 'root',
      password: 'pw',
      readyTimeout: 10_000,
    });
    expect(manager.status('t1')).toBe('running');
    expect(manager.states()).toEqual([
      {
        name: 't1',
        server: 'srv',
        localPort,
        remoteHost: '127.0.0.1',
        remotePort: 3306,
        autoStart: false,
        status: 'running',
      },
    ]);
    expect(events.filter((e) => (e as { type: string }).type === 'log')).toEqual([
      { type: 'log', level: 'info', message: '正在连接 10.0.0.1...' },
      { type: 'log', level: 'info', message: 'SSH 已连接 root@10.0.0.1' },
      {
        type: 'log',
        level: 'success',
        message: `隧道 "t1" 已启动: localhost:${localPort} -> 127.0.0.1:3306`,
      },
    ]);
    manager.stopAll();
  });

  it('start 带 privateKey：路径展开后读文件内容传 ssh2（与 v0.1.0 readPrivateKey 等价）', async () => {
    const keyDir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    const keyPath = resolve(keyDir, 'id_test');
    writeFileSync(keyPath, 'FAKE-KEY-CONTENT\n', 'utf-8');
    try {
      const localPort = await freePort();
      const manager = createTunnelManager(
        configOf(
          [serverConfig({ password: undefined, privateKey: keyPath })],
          [tunnelConfig({ localPort })],
        ),
      );
      const pending = manager.start('t1');
      await flushMicrotasks();
      await pending;

      expect(FakeClient.instances[0]!.connectConfig).toMatchObject({ privateKey: 'FAKE-KEY-CONTENT\n' });
      expect(FakeClient.instances[0]!.connectConfig).not.toHaveProperty('password');
      manager.stopAll();
    } finally {
      rmSync(keyDir, { recursive: true, force: true });
    }
  });

  it('start 重复启动抛「已在运行」、start 未知隧道抛「未找到隧道」', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf([serverConfig()], [tunnelConfig({ localPort })]),
    );
    const pending = manager.start('t1');
    await flushMicrotasks();
    await pending;

    await expect(manager.start('t1')).rejects.toThrow('隧道 "t1" 已在运行');
    expect(manager.status('t1')).toBe('running'); // 重复启动不影响既有运行态
    await expect(manager.start('nope')).rejects.toThrow('未找到隧道: nope');
    manager.stopAll();
  });

  it('start 找不到服务器抛错（引用的 server 名不在 servers 里）', async () => {
    const manager = createTunnelManager(configOf([], [tunnelConfig({ server: 'ghost' })]));
    await expect(manager.start('t1')).rejects.toThrow('找不到服务器: ghost');
    expect(manager.status('t1')).toBe('stopped');
  });

  it('start 连接失败：reject 原错误、states 转 error 带原因（旧 useTunnels 行语义并入）', async () => {
    FakeClient.nextOutcome = 'error';
    FakeClient.nextError = new Error('ECONNREFUSED');
    const manager = createTunnelManager(configOf([serverConfig()], [tunnelConfig()]));

    await expect(manager.start('t1')).rejects.toThrow('ECONNREFUSED');
    expect(manager.status('t1')).toBe('stopped');
    const row = manager.states()[0]!;
    expect(row.status).toBe('error');
    expect(row.message).toBe('ECONNREFUSED');
  });

  it('start 连接超时：12s 无 ready → reject「SSH 连接超时」', async () => {
    vi.useFakeTimers();
    FakeClient.nextOutcome = 'hang';
    const manager = createTunnelManager(configOf([serverConfig()], [tunnelConfig()]));

    const pending = manager.start('t1');
    const settled = pending.then(
      () => 'ok',
      (e: Error) => e.message,
    );
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await settled).toBe('SSH 连接超时');
    expect(manager.status('t1')).toBe('stopped');
  });

  it('start 监听失败（端口被占）：reject 并 end SSH 连接（不留连接泄漏）', async () => {
    const localPort = await freePort();
    const squatter = createServer();
    await new Promise<void>((r) => squatter.listen(localPort, '127.0.0.1', () => r()));
    try {
      const manager = createTunnelManager(
        configOf([serverConfig()], [tunnelConfig({ localPort })]),
      );
      await expect(manager.start('t1')).rejects.toThrow();
      expect(FakeClient.instances[0]!.ended).toBe(true); // 听失败即断 SSH（v0.1.0 泄漏修正）
      expect(manager.status('t1')).toBe('stopped');
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });

  it('stop：关闭本地监听与 SSH；stop 未运行隧道为 no-op', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf([serverConfig()], [tunnelConfig({ localPort })]),
    );
    const pending = manager.start('t1');
    await flushMicrotasks();
    await pending;

    manager.stop('t1');
    expect(manager.status('t1')).toBe('stopped');
    expect(FakeClient.instances[0]!.ended).toBe(true);
    // 本地端口已释放：可再次绑定
    const rebind = createServer();
    await new Promise<void>((r) => rebind.listen(localPort, '127.0.0.1', () => r()));
    await new Promise<void>((r) => rebind.close(() => r()));

    expect(() => manager.stop('t1')).not.toThrow(); // 二次 stop no-op
  });

  it('stopAll：多隧道一并停止', async () => {
    const portA = await freePort();
    const portB = await freePort();
    const manager = createTunnelManager(
      configOf(
        [serverConfig()],
        [tunnelConfig({ name: 'a', localPort: portA }), tunnelConfig({ name: 'b', localPort: portB })],
      ),
    );
    for (const name of ['a', 'b']) {
      const pending = manager.start(name);
      await flushMicrotasks();
      await pending;
    }
    expect(manager.status('a')).toBe('running');
    expect(manager.status('b')).toBe('running');

    manager.stopAll();
    expect(manager.status('a')).toBe('stopped');
    expect(manager.status('b')).toBe('stopped');
  });

  it('SSH 连接断开（close）：自动停隧道 + stopped 事件 + warn 日志 + states 转 error', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf([serverConfig()], [tunnelConfig({ localPort })]),
    );
    const events = collect(manager);
    const pending = manager.start('t1');
    await flushMicrotasks();
    await pending;

    FakeClient.instances[0]!.emit('close');
    expect(manager.status('t1')).toBe('stopped');
    expect(events).toContainEqual({ type: 'stopped', name: 't1', reason: 'disconnect' });
    expect(events).toContainEqual({ type: 'log', level: 'warn', message: '隧道 "t1" SSH 连接断开' });
    const row = manager.states()[0]!;
    expect(row.status).toBe('error');
    expect(row.message).toBe('SSH 连接断开');
  });

  it('SSH 运行中错误（error）：自动停隧道 + stopped 事件 + error 日志', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf([serverConfig()], [tunnelConfig({ localPort })]),
    );
    const events = collect(manager);
    const pending = manager.start('t1');
    await flushMicrotasks();
    await pending;

    FakeClient.instances[0]!.emit('error', new Error('connection reset'));
    expect(manager.status('t1')).toBe('stopped');
    expect(events).toContainEqual({ type: 'stopped', name: 't1', reason: 'error' });
    expect(events).toContainEqual({ type: 'log', level: 'error', message: '隧道 "t1" SSH 错误' });
    expect(manager.states()[0]!.status).toBe('error');
  });

  it('autoStart：只启 autoStart 隧道、运行中跳过、单个失败继续并记 error 日志', async () => {
    const portA = await freePort();
    const portB = await freePort();
    const manager = createTunnelManager(
      configOf(
        [serverConfig(), serverConfig({ name: 'ghost-srv', host: '10.0.0.2' })],
        [
          tunnelConfig({ name: 'auto-ok', localPort: portA, autoStart: true }),
          tunnelConfig({ name: 'manual', localPort: portB, autoStart: false }),
          tunnelConfig({ name: 'auto-fail', server: 'ghost', autoStart: true }),
        ],
      ),
    );
    const events = collect(manager);

    await manager.autoStart();

    expect(manager.status('auto-ok')).toBe('running');
    expect(manager.status('manual')).toBe('stopped'); // 非 autoStart 不动
    expect(manager.status('auto-fail')).toBe('stopped');
    expect(events).toContainEqual({
      type: 'log',
      level: 'error',
      message: '隧道 "auto-fail" 启动失败: 找不到服务器: ghost',
    });

    // 二次 autoStart：运行中跳过，不重复连接
    await manager.autoStart();
    expect(FakeClient.instances).toHaveLength(1);
    manager.stopAll();
  });

  it('数据面：本地端口 → forwardOut(remoteHost:remotePort) 双向透传', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf(
        [serverConfig()],
        [tunnelConfig({ localPort, remoteHost: 'db.internal', remotePort: 5432 })],
      ),
    );
    const pending = manager.start('t1');
    await flushMicrotasks();
    await pending;

    const client: Socket = netConnect({ host: '127.0.0.1', port: localPort });
    await new Promise<void>((r) => client.once('connect', () => r()));
    // 等 net 服务端 accept → forwardOut 发生（FakeClient 异步吐流）
    await new Promise((r) => setTimeout(r, 20));
    expect(FakeClient.instances[0]!.forwardCalls[0]).toMatchObject({
      dstHost: 'db.internal',
      dstPort: 5432,
    });

    client.write('ping');
    await new Promise((r) => setTimeout(r, 20));
    const received: Buffer[] = [];
    client.on('data', (chunk: Buffer) => received.push(chunk));
    client.write('ping');
    await new Promise((r) => setTimeout(r, 20));
    expect(Buffer.concat(received).toString()).toContain('ping'); // socket→stream 回环可观察

    client.destroy();
    manager.stopAll();
  });

  it('onEvent 取消订阅后不再收事件', async () => {
    const localPort = await freePort();
    const manager = createTunnelManager(
      configOf([serverConfig()], [tunnelConfig({ localPort })]),
    );
    const seen: unknown[] = [];
    const off = manager.onEvent((e) => seen.push(e));
    off();
    const pending = manager.start('t1');
    await flushMicrotasks();
    await pending;
    expect(seen).toEqual([]);
    manager.stopAll();
  });

  it('R24 锚：createTunnelManager 接受 config getter——操作时重读（会话内新增隧道 states() 即刻可见）', () => {
    // mock config 可变注入：getter 每次返回当前配置快照（模拟 loadConfig 读盘返回新对象）
    let cfg = configOf([], []);
    const manager = createTunnelManager(() => cfg);
    expect(manager.states()).toEqual([]);

    // 会话内 config.json 新增服务器+隧道
    cfg = configOf([serverConfig()], [tunnelConfig()]);
    expect(manager.states().map((t) => t.name)).toEqual(['t1']); // 修复前（构造时快照）红
  });
});
