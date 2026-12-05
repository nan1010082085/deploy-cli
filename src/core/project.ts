import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { homedir } from 'os';
import { resolve } from 'path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { isValidSlug } from './nginx';
import { loadConfig, saveConfig } from './config';
import { PROJECT_LABEL, type DeployYaml, type ProjectType } from './types';
import type { AppConfig, ProjectConfig } from '../types';

const VALID_TYPES: readonly string[] = ['compose', 'image', 'static'];
const DEFAULT_COMPOSE_FILE = 'docker-compose.yml';
const VALID_SSL: readonly string[] = ['none', 'acme', 'custom'];
const VALID_UPDATE: readonly string[] = ['git-pull', 'none'];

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

/** 校验并规范化 deploy.yaml 模型：name（含 slug 形状）→ type 合法性 → 类型必填字段 → nginx.domain 非空 → deploy 段值域 */
function validate(raw: Record<string, unknown>): DeployYaml {
  const name = raw.name;
  if (typeof name !== 'string' || name.trim() === '') {
    throw new ProjectConfigError('缺少必填字段: name（项目名不能为空）', 'name');
  }
  // F4：name 兼作 nginx 站点 slug，形状校验前移到注册/加载期，避免部署到 nginx 步才被拒（部分上线）
  if (!isValidSlug(name)) {
    throw new ProjectConfigError(
      `name 非法: ${JSON.stringify(name)}，仅允许小写字母、数字与连字符且以字母数字开头（name 将用作 nginx 站点 slug）`,
      'name',
    );
  }
  const type = raw.type;
  if (type === undefined || type === null) {
    throw new ProjectConfigError('缺少必填字段: type', 'type');
  }
  if (typeof type !== 'string' || !VALID_TYPES.includes(type)) {
    throw new ProjectConfigError(`type 非法: ${JSON.stringify(type)}，合法值: compose | image | static`, 'type');
  }
  if (type === 'image' && (typeof raw.image !== 'string' || raw.image.trim() === '')) {
    throw new ProjectConfigError('image 型缺少必填字段: image', 'image');
  }
  if (type === 'static' && (typeof raw.root !== 'string' || raw.root.trim() === '')) {
    throw new ProjectConfigError('static 型缺少必填字段: root', 'root');
  }
  // R14/F10：services 是状态面板/部署的容器过滤输入，形状不可靠会静默错滤（字符串会退化成子串匹配）——存在即校验
  // R15②：服务名带首尾空白同样静默错滤（label 全等匹配永不命中）——拒
  if (raw.services !== undefined && raw.services !== null) {
    if (!Array.isArray(raw.services) || raw.services.some((s) => typeof s !== 'string' || s.trim() === '' || s !== s.trim())) {
      throw new ProjectConfigError(
        'services 应为字符串数组（参与部署/状态面板的服务名，如 [web]；服务名不能为空、不得带首尾空白）',
        'services',
      );
    }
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
  // deploy 段值域校验：拼错值会被 runDeploy 静默跳过（如 update: gitpull 不命中 'git-pull' 就跳过 git pull，
  // 部署全 ✓ 但跑的是旧代码）——存在即校验；缺失/null=跳过该步的计划口径，保留不动
  if (raw.deploy !== undefined && raw.deploy !== null) {
    const deploy = raw.deploy;
    if (typeof deploy !== 'object' || Array.isArray(deploy)) {
      throw new ProjectConfigError('deploy 应为对象', 'deploy');
    }
    const dp = deploy as Record<string, unknown>;
    if (dp.update !== undefined && dp.update !== null) {
      if (typeof dp.update !== 'string' || !VALID_UPDATE.includes(dp.update)) {
        throw new ProjectConfigError(
          `deploy.update 非法: ${JSON.stringify(dp.update)}，合法值: git-pull | none（不设=不自动更新）`,
          'deploy.update',
        );
      }
    }
    if (dp.build !== undefined && dp.build !== null && typeof dp.build !== 'string') {
      throw new ProjectConfigError('deploy.build 应为字符串（构建命令）', 'deploy.build');
    }
    for (const hook of ['pre', 'post'] as const) {
      const hooks = dp[hook];
      if (hooks !== undefined && hooks !== null && (!Array.isArray(hooks) || hooks.some((c) => typeof c !== 'string'))) {
        throw new ProjectConfigError(`deploy.${hook} 应为字符串数组（命令列表）`, `deploy.${hook}`);
      }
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

/** 注册冲突预检（addProject/createManagedProject 共用）：同名或同路径均拒，文案口径与 addProject 一致 */
function assertRegistrable(cfg: AppConfig, name: string, normalizedPath: string): void {
  const byName = cfg.projects.find((p) => p.name === name);
  if (byName) {
    throw new Error(`项目已注册: ${name}（${byName.path}），请先 remove 再 add`);
  }
  const byPath = cfg.projects.find((p) => resolve(p.path) === normalizedPath);
  if (byPath) {
    throw new Error(`路径已注册为项目 ${byPath.name}: ${normalizedPath}`);
  }
}

/** 读 <dir>/deploy.yaml 取 name 注册进 cfg.projects（不落盘，由调用方 saveConfig）；dir 在核心层 resolve 归一（M2-T2 #9） */
export function addProject(cfg: AppConfig, dir: string): AppConfig {
  const normalized = resolve(dir);
  const config = loadProject(normalized);
  assertRegistrable(cfg, config.name, normalized);
  const entry: ProjectConfig = { name: config.name, path: normalized, deployDir: 'deploy' };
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

/** image 型生成的 docker-compose.yml 标记头（护栏 marker）：既有同名文件无此头则拒绝覆盖（终审 M1：防绑架项目文件） */
export const COMPOSE_MARKER = '# generated by deploy-cli — do not edit';

/** marker 判定扫描窗口（A2）：不再死盯首行——运维头注释把 marker 挤到前几行仍认；窗口外不认 */
const MARKER_SCAN_LINES = 10;

/** 既有文件内容是否带 COMPOSE_MARKER 头（前 10 行内任一行，M2-T2 A2：不再信任首行） */
export function hasComposeMarker(content: string): boolean {
  return content
    .split('\n')
    .slice(0, MARKER_SCAN_LINES)
    .some((line) => line.trim() === COMPOSE_MARKER);
}

/** image 型 → docker-compose.yml 文本（compose 中 env 的键名为 environment），首行带 COMPOSE_MARKER 标记头 */
export function generateCompose(d: DeployYaml): string {
  if (d.type !== 'image') {
    throw new ProjectConfigError(`generateCompose 仅支持 image 型项目（当前 type: ${d.type}）`, 'type');
  }
  if (typeof d.image !== 'string' || d.image.trim() === '') {
    throw new ProjectConfigError('image 型缺少必填字段: image', 'image');
  }
  const service: Record<string, unknown> = { image: d.image };
  // 服务级归属 label（M2-T3）：容器归属判定优先匹配，根治同名段碰撞
  service.labels = { [PROJECT_LABEL]: d.name };
  if (d.ports && d.ports.length > 0) service.ports = d.ports;
  if (d.volumes && d.volumes.length > 0) service.volumes = d.volumes;
  if (d.env && Object.keys(d.env).length > 0) service.environment = d.env;
  return `${COMPOSE_MARKER}\n${stringifyYaml({ services: { [d.name]: service } })}`;
}

/** 托管项目名形状（与 nginx SLUG_RE 同一正则：小写字母数字与连字符、字母数字开头） */
const MANAGED_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/** 托管根目录 ~/.deploy-cli/projects（spec 反目标「绑架项目文件」：image/static 无源码项目的唯一可写落点） */
export function managedRoot(): string {
  return resolve(homedir(), '.deploy-cli', 'projects');
}

/** 托管项目目录 <managedRoot>/<name>；name 先过形状校验（防路径穿越/大写/空白非法名） */
export function managedDir(name: string): string {
  if (!MANAGED_NAME_RE.test(name)) {
    throw new ProjectConfigError(
      `name 非法: ${JSON.stringify(name)}，仅允许小写字母、数字与连字符且以字母数字开头（托管目录名）`,
      'name',
    );
  }
  return resolve(managedRoot(), name);
}

/**
 * compose 型向导闸（M2-T6 concern④）：托管目录内默认 compose 文件（docker-compose.yml）是否就位。
 * createManagedProject 只落 deploy.yaml（compose 文件归用户自备），缺文件=造出不可部署项目——
 * 向导在完成前用本检查拦下（src/tui 不得 import fs，存在性检查归 core）。
 */
export function managedComposeExists(name: string): boolean {
  return existsSync(resolve(managedDir(name), DEFAULT_COMPOSE_FILE));
}

/**
 * 一键建托管项目（M2-T3，Task 6 创建向导的 API）：校验 → 托管目录落 deploy.yaml（image 型加生成 compose，含 COMPOSE_MARKER+归属 label）→ 自动注册进 config.json。
 * 护栏：非法输入/注册冲突零落盘；既有 deploy.yaml 与无 marker 头 compose 一律拒绝覆盖（防绑架项目文件）；文件绝不写 cwd。
 */
export function createManagedProject(input: {
  name: string;
  type: ProjectType;
  image?: string;
  ports?: string[];
  volumes?: string[];
  env?: Record<string, string>;
  root?: string;
  nginx?: { domain: string; upstream?: string; ssl: 'none' | 'acme' };
  services?: string[];
}): { dir: string; config: DeployYaml } {
  const dir = managedDir(input.name);
  const raw: Record<string, unknown> = { name: input.name, type: input.type };
  if (input.services !== undefined) raw.services = input.services;
  if (input.type === 'image') {
    raw.image = input.image;
    raw.ports = input.ports;
    raw.volumes = input.volumes;
    raw.env = input.env;
  }
  if (input.type === 'static') raw.root = input.root;
  if (input.nginx !== undefined) raw.nginx = input.nginx;
  // 先校验后落盘：image/static 必填、nginx/services 形状在此步拒，非法输入不得留半成品目录
  const config = validate(raw);

  const yamlPath = resolve(dir, 'deploy.yaml');
  const composePath = resolve(dir, DEFAULT_COMPOSE_FILE);
  const composeText = config.type === 'image' ? generateCompose(config) : undefined;
  if (existsSync(yamlPath)) {
    // T3#5：覆盖护栏冲突在目标路径而非 name 字段——field 分类 'name'→'path'（field 语义=出问题的字段）
    throw new ProjectConfigError(`托管目录已有 deploy.yaml，拒绝覆盖: ${yamlPath}`, 'path');
  }
  if (composeText !== undefined && existsSync(composePath) && !hasComposeMarker(readFileSync(composePath, 'utf-8'))) {
    throw new ProjectConfigError(
      `托管目录已有非 deploy-cli 生成的 ${DEFAULT_COMPOSE_FILE}（缺 marker 头 "${COMPOSE_MARKER}"），拒绝覆盖: ${composePath}`,
      'path',
    );
  }
  // 注册冲突预检先于写盘：同名/同路径项目已注册时不留半成品
  assertRegistrable(loadConfig(), config.name, dir);

  mkdirSync(dir, { recursive: true });
  saveProject(dir, config);
  if (composeText !== undefined) writeFileSync(composePath, composeText, 'utf-8');
  // 自动注册（创建向导建好即可 project list/deploy）；addProject 复检同名/同路径。
  // T3#5：注册（saveConfig）失败时托管文件已落盘——报错必须带半成品提示与补救指引，不得静默丢线索
  try {
    saveConfig(addProject(loadConfig(), dir));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `托管项目文件已写入 ${dir} 但注册 config.json 失败（半成品）: ${reason}；` +
        `可执行 deploy-cli project add ${dir} 补注册，或删除该目录后重试`,
    );
  }

  return { dir, config };
}
