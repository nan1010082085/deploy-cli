import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { resolve } from 'path';
import type { AppConfig } from '../../src/types';

/** 每次重新导入，使 CONFIG_PATH 按 stub 后的 HOME 重新计算 */
async function importConfig() {
  vi.resetModules();
  return await import('../../src/core/config');
}

describe('core/config', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    vi.stubEnv('HOME', home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('loadConfig 无文件时创建默认', async () => {
    const { loadConfig, CONFIG_PATH } = await importConfig();
    const cfg = loadConfig();
    expect(cfg).toEqual({ servers: [], tunnels: [], projects: [] });
    expect(CONFIG_PATH).toBe(resolve(home, '.deploy-cli', 'config.json'));
    const onDisk = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));
    expect(onDisk).toEqual({ servers: [], tunnels: [], projects: [] });
  });

  it('save/load 往返保留 projects 注册，deployDir/server 可缺省', async () => {
    const { loadConfig, saveConfig } = await importConfig();
    const config: AppConfig = {
      servers: [],
      tunnels: [],
      projects: [{ name: 'x', path: '/tmp/x' }] as AppConfig['projects'],
    };
    saveConfig(config);
    const cfg = loadConfig();
    expect(cfg.projects).toHaveLength(1);
    expect(cfg.projects[0]!.name).toBe('x');
    expect(cfg.projects[0]!.path).toBe('/tmp/x');
    expect(cfg.projects[0]!.deployDir).toBe('deploy');
    expect(cfg.projects[0]!.server).toBeUndefined();
  });

  it('损坏配置（JSON 解析失败）报含路径的错', async () => {
    const { loadConfig, CONFIG_PATH } = await importConfig();
    mkdirSync(resolve(home, '.deploy-cli'), { recursive: true });
    writeFileSync(CONFIG_PATH, '{ not valid json', 'utf-8');
    expect(() => loadConfig()).toThrowError(CONFIG_PATH);
  });

  it('非对象配置根报配置错误而非 TypeError', async () => {
    const { loadConfig, CONFIG_PATH } = await importConfig();
    mkdirSync(resolve(home, '.deploy-cli'), { recursive: true });
    for (const content of ['[1, 2]', 'null']) {
      writeFileSync(CONFIG_PATH, content, 'utf-8');
      let caught: unknown;
      try {
        loadConfig();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).name).not.toBe('TypeError');
      expect((caught as Error).message).toContain(CONFIG_PATH);
    }
  });

  it('expandPath 展开 ~', async () => {
    const { expandPath } = await importConfig();
    expect(expandPath('~/a').startsWith(homedir())).toBe(true);
    expect(expandPath('~/a')).toBe(resolve(homedir(), 'a'));
  });

  it('loadConfig 首建日志可注入 sink，注入后不打裸 console（M2-T2 #4）', async () => {
    const { loadConfig } = await importConfig();
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let consoleCalls = -1;
    try {
      loadConfig((line) => lines.push(line));
      consoleCalls = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(consoleCalls).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('已创建默认配置');
  });

  it('loadConfig 缺省 sink 仍走 console.log（#4 缺省不变）', async () => {
    const { loadConfig } = await importConfig();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let seen = '';
    try {
      loadConfig();
      seen = String(spy.mock.calls[0]?.[0] ?? '');
    } finally {
      spy.mockRestore();
    }
    expect(seen).toContain('已创建默认配置');
  });

  it('配置字段非数组报「应为数组」而非 TypeError（F11 补测 asArray）', async () => {
    const { loadConfig, CONFIG_PATH } = await importConfig();
    mkdirSync(resolve(home, '.deploy-cli'), { recursive: true });
    writeFileSync(CONFIG_PATH, JSON.stringify({ servers: {}, tunnels: [], projects: [] }), 'utf-8');
    expect(() => loadConfig()).toThrowError(/servers 应为数组/);
    writeFileSync(CONFIG_PATH, JSON.stringify({ servers: [], tunnels: 'x', projects: [] }), 'utf-8');
    expect(() => loadConfig()).toThrowError(/tunnels 应为数组/);
    writeFileSync(CONFIG_PATH, JSON.stringify({ servers: [], tunnels: [], projects: 5 }), 'utf-8');
    expect(() => loadConfig()).toThrowError(/projects 应为数组/);
  });
});
