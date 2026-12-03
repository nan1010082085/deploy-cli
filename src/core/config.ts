import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { homedir } from 'os';
import type { AppConfig, ProjectConfig } from '../types';

const CONFIG_DIR = resolve(homedir(), '.deploy-cli');
const CONFIG_PATH = resolve(CONFIG_DIR, 'config.json');

const DEFAULT_CONFIG: AppConfig = {
  servers: [],
  tunnels: [],
  projects: [],
};

/** 读取配置，不存在则创建默认配置；projects 缺 deployDir 时补默认值 'deploy' */
export function loadConfig(): AppConfig {
  if (!existsSync(CONFIG_PATH)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
    saveConfig(DEFAULT_CONFIG);
    console.log(`[config] 已创建默认配置: ${CONFIG_PATH}`);
    return { servers: [], tunnels: [], projects: [] };
  }
  const raw = readFileSync(CONFIG_PATH, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<AppConfig>;
  return {
    servers: parsed.servers ?? [],
    tunnels: parsed.tunnels ?? [],
    projects: (parsed.projects ?? []).map((project) => normalizeProject(project)),
  };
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
