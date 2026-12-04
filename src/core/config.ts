import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { homedir } from 'os';
import type { AppConfig, ProjectConfig, ServerConfig, TunnelConfig } from '../types';

const CONFIG_DIR = resolve(homedir(), '.deploy-cli');
const CONFIG_PATH = resolve(CONFIG_DIR, 'config.json');

const DEFAULT_CONFIG: AppConfig = {
  servers: [],
  tunnels: [],
  projects: [],
};

/** 读取配置，不存在则创建默认配置；projects 缺 deployDir 时补默认值 'deploy'。
 * 首建提示走可注入 log sink（M2-T2 #4），缺省仍打 console.log。 */
export function loadConfig(log: (line: string) => void = (line) => console.log(line)): AppConfig {
  if (!existsSync(CONFIG_PATH)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
    saveConfig(DEFAULT_CONFIG);
    log(`[config] 已创建默认配置: ${CONFIG_PATH}`);
    return { servers: [], tunnels: [], projects: [] };
  }
  const raw = readFileSync(CONFIG_PATH, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`配置文件损坏（JSON 解析失败）: ${CONFIG_PATH}: ${reason}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`配置文件损坏（应为 JSON 对象）: ${CONFIG_PATH}`);
  }
  const config = parsed as Partial<AppConfig>;
  return {
    servers: asArray(config.servers, 'servers') as ServerConfig[],
    tunnels: asArray(config.tunnels, 'tunnels') as TunnelConfig[],
    projects: (asArray(config.projects, 'projects') as (Partial<ProjectConfig> & { name: string; path: string })[]).map(
      (project) => normalizeProject(project),
    ),
  };
}

/** 字段缺省视为空数组；非数组抛配置错误（含路径），避免 TypeError 崩溃 */
function asArray(value: unknown, key: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`配置文件损坏（${key} 应为数组）: ${CONFIG_PATH}`);
  }
  return value;
}

/** 写入配置 */
export function saveConfig(config: AppConfig): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', 'utf-8');
}

/** 展开 ~ 路径 */
export function expandPath(p: string): string {
  if (p.startsWith('~/')) return resolve(homedir(), p.slice(2));
  if (p === '~') return homedir();
  return resolve(p);
}

/** 读入的项目元素缺 deployDir 时补默认值（配置文件可省略该字段） */
function normalizeProject(project: Partial<ProjectConfig> & { name: string; path: string }): ProjectConfig {
  return { ...project, deployDir: project.deployDir ?? 'deploy' };
}

export { CONFIG_PATH };
