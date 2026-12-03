import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { DeployYaml, ProjectType } from './types';
import type { AppConfig, ProjectConfig } from '../types';

const VALID_TYPES: readonly string[] = ['compose', 'image', 'static'];
const DEFAULT_COMPOSE_FILE = 'docker-compose.yml';
const VALID_SSL: readonly string[] = ['none', 'acme', 'custom'];

/** deploy.yaml 配置错误；field 指向出问题的字段（如 'type'、'image'、'nginx.domain'） */
export class ProjectConfigError extends Error {
  readonly field?: string;

  constructor(message: string, field?: string) {
    super(message);
    this.name = 'ProjectConfigError';
    this.field = field;
  }
}

/** 读取 <dir>/deploy.yaml 并校验，失败抛 ProjectConfigError */
export function loadProject(dir: string): DeployYaml {
  const yamlPath = resolve(dir, 'deploy.yaml');
  let raw: string;
  try {
    raw = readFileSync(yamlPath, 'utf-8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new ProjectConfigError(`缺少 deploy.yaml: ${yamlPath}`);
    }
    throw new ProjectConfigError(`读取 deploy.yaml 失败: ${yamlPath}: ${reason}`);
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ProjectConfigError(`deploy.yaml 解析失败: ${yamlPath}: ${reason}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ProjectConfigError(`deploy.yaml 应为 YAML 对象: ${yamlPath}`);
  }
  return validate(parsed as Record<string, unknown>);
}

/** 校验并规范化 deploy.yaml 模型：name → type 合法性 → 类型必填字段 → nginx.domain 非空 */
function validate(raw: Record<string, unknown>): DeployYaml {
  const name = raw.name;
  if (typeof name !== 'string' || name.trim() === '') {
    throw new ProjectConfigError('缺少必填字段: name（项目名不能为空）', 'name');
  }
  const type = raw.type;
  if (type === undefined || type === null) {
    throw new ProjectConfigError('缺少必填字段: type', 'type');
  }
  if (typeof type !== 'string' || !VALID_TYPES.includes(type)) {
    throw new ProjectConfigError(`type 非法: ${JSON.stringify(type)}，合法值: compose | image | static`, 'type');
  }
  if (type === 'image' && (typeof raw.image !== 'string' || raw.image === '')) {
    throw new ProjectConfigError('image 型缺少必填字段: image', 'image');
  }
  if (type === 'static' && (typeof raw.root !== 'string' || raw.root === '')) {
    throw new ProjectConfigError('static 型缺少必填字段: root', 'root');
  }
  if (raw.nginx !== undefined && raw.nginx !== null) {
    const nginx = raw.nginx;
    if (typeof nginx !== 'object' || Array.isArray(nginx)) {
      throw new ProjectConfigError('nginx 应为对象', 'nginx');
    }
    const n = nginx as Record<string, unknown>;
    if (typeof n.domain !== 'string' || n.domain.trim() === '') {
      throw new ProjectConfigError('nginx.domain 不能为空', 'nginx.domain');
    }
    if (typeof n.ssl !== 'string' || !VALID_SSL.includes(n.ssl)) {
      throw new ProjectConfigError('nginx.ssl 缺失或非法，合法值: none | acme | custom', 'nginx.ssl');
    }
  }
  const d = raw as unknown as DeployYaml;
  if (d.type === 'compose' && (d.composeFile === undefined || d.composeFile === null)) {
    d.composeFile = DEFAULT_COMPOSE_FILE;
  }
  return d;
}

/** 校验后写出 <dir>/deploy.yaml */
export function saveProject(dir: string, d: DeployYaml): void {
  const normalized = validate({ ...(d as unknown as Record<string, unknown>) });
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(normalized)) {
    if (value !== undefined) out[key] = value;
  }
  writeFileSync(resolve(dir, 'deploy.yaml'), stringifyYaml(out), 'utf-8');
}

/** 注册表项目：config 为 deploy.yaml 解析结果，坏配置降级为 null + error */
export interface RegisteredProject {
  name: string;
  path: string;
  config: DeployYaml | null;
  error?: string;
}

/** 列出注册表项目；单个坏配置降级 {config:null,error}，不中断其余项目 */
export function listProjects(cfg: AppConfig): RegisteredProject[] {
  return cfg.projects.map((project) => {
    try {
      return { name: project.name, path: project.path, config: loadProject(project.path) };
    } catch (error) {
      return {
        name: project.name,
        path: project.path,
        config: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

/** 读 <dir>/deploy.yaml 取 name 注册进 cfg.projects（不落盘，由调用方 saveConfig） */
export function addProject(cfg: AppConfig, dir: string): AppConfig {
  const config = loadProject(dir);
  const byName = cfg.projects.find((p) => p.name === config.name);
  if (byName) {
    throw new Error(`项目已注册: ${config.name}（${byName.path}），请先 remove 再 add`);
  }
  const byPath = cfg.projects.find((p) => p.path === dir);
  if (byPath) {
    throw new Error(`路径已注册为项目 ${byPath.name}: ${dir}`);
  }
  const entry: ProjectConfig = { name: config.name, path: dir, deployDir: 'deploy' };
  return { ...cfg, projects: [...cfg.projects, entry] };
}

/** 从 cfg.projects 注销指定项目（不落盘，由调用方 saveConfig） */
export function removeProject(cfg: AppConfig, name: string): AppConfig {
  const projects = cfg.projects.filter((p) => p.name !== name);
  if (projects.length === cfg.projects.length) {
    throw new Error(`未找到项目: ${name}`);
  }
  return { ...cfg, projects };
}

/** image 型 → docker-compose.yml 文本（compose 中 env 的键名为 environment） */
export function generateCompose(d: DeployYaml): string {
  if (d.type !== 'image') {
    throw new ProjectConfigError(`generateCompose 仅支持 image 型项目（当前 type: ${d.type}）`, 'type');
  }
  if (typeof d.image !== 'string' || d.image === '') {
    throw new ProjectConfigError('image 型缺少必填字段: image', 'image');
  }
  const service: Record<string, unknown> = { image: d.image };
  if (d.ports && d.ports.length > 0) service.ports = d.ports;
  if (d.volumes && d.volumes.length > 0) service.volumes = d.volumes;
  if (d.env && Object.keys(d.env).length > 0) service.environment = d.env;
  return stringifyYaml({ services: { [d.name]: service } });
}
