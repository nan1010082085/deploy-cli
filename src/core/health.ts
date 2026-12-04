import { createDocker, type ContainerInfo, type DockerApi } from './docker';
import { run, type Runner } from './exec';
import { createNginx } from './nginx';
import { COMPOSE_SERVICE_LABEL, PROJECT_LABEL, type DeployYaml } from './types';

export interface HttpProbe {
  ok: boolean;
  status?: number;
  error?: string;
}

/** 把 fetch 失败原因（含 cause / AggregateError 链）摊平成含关键码的单行摘要 */
function describeFetchError(error: unknown, timeoutMs: number): string {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `timeout: 健康探测超时（${timeoutMs}ms）`;
  }
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    const code = (current as NodeJS.ErrnoException).code;
    parts.push(code !== undefined ? `${current.message}（${code}）` : current.message);
    const aggregate = current as AggregateError;
    current = current.cause ?? (Array.isArray(aggregate.errors) ? aggregate.errors[0] : undefined);
  }
  return parts.join(': ') || String(error);
}

/** HTTP 健康探测（global fetch，默认 5s 超时）：2xx → ok；非 2xx/连接拒绝/超时 → ok:false 附 status 或 error */
export async function httpProbe(url: string, timeoutMs = 5000): Promise<HttpProbe> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return { ok: true, status: res.status };
    return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, error: describeFetchError(error, timeoutMs) };
  }
}

/**
 * 容器归属判定（M2-T3 归属 label 化）：
 * 1. **label 优先**——容器带 `deploy-cli.project` 归属 label 时只认 label（generateCompose 生成的容器都带），
 *    同名段碰撞根治（`happy-app-1` 段匹配会撞上项目 `app`，label 指名 `happy-app` 后不再误配）；
 * 2. **无 label 回退**精确名后过滤（历史兼容）：docker `--filter name=` 是子串匹配（`app` 会误伤 `myapp`/`application`），
 *    这里要求项目名以完整连字符分段连续出现在容器名中（兼容 compose 的 `<前缀>-<服务名>-<序号>` 命名）。
 *    末段 `-<数字>` 是 compose 副本号而非名字成分，先剥掉再匹配——否则 `...-test-2`（test 的 2 号副本）
 *    会误配名为 `test-2` 的项目；恰以项目名命名的容器（container_name）走全等判定不受剥离影响。
 */
export function containerBelongsToProject(
  containerName: string,
  projectName: string,
  labels?: Record<string, string> | null,
): boolean {
  if (projectName === '') return false;
  const owned = labels?.[PROJECT_LABEL];
  if (owned) return owned === projectName;
  if (containerName === projectName) return true;
  const segments = containerName.replace(/-\d+$/, '').split('-');
  const want = projectName.split('-');
  for (let i = 0; i + want.length <= segments.length; i++) {
    if (want.every((w, j) => segments[i + j] === w)) return true;
  }
  return false;
}

/**
 * 项目容器集合：docker name 过滤（子串）+ label 优先归属过滤（无 label 回退精确名后过滤）。
 * all 语义可选（M2-T2 #14，与 ps --all 口径一致）：缺省 true=含已停止容器（status/deploy 现口径不变），
 * false=只查运行中（ps 不带 --all 的口径）。
 * services 过滤（R14/F10）：非空时只留 `com.docker.compose.service` 命中声明服务的容器（缺省/空=全部）。
 */
export async function findProjectContainers(
  docker: DockerApi,
  projectName: string,
  opts: { all?: boolean; services?: string[] } = {},
): Promise<ContainerInfo[]> {
  const listOpts: { all?: boolean; name?: string } = { name: projectName };
  if (opts.all ?? true) listOpts.all = true;
  const all = await docker.listContainers(listOpts);
  const wanted = opts.services ?? [];
  return all.filter((c) => {
    if (!containerBelongsToProject(c.name, projectName, c.labels)) return false;
    if (wanted.length === 0) return true;
    const service = c.labels?.[COMPOSE_SERVICE_LABEL];
    return service !== undefined && wanted.includes(service);
  });
}

export interface ProjectHealth {
  name: string;
  containers: ContainerInfo[];
  http?: HttpProbe;
  nginxPresent?: boolean;
}

/** deploy-cli 管理的站点 conf 是否在位；nginx 目录不可读（未装/无权限）→ undefined（未知） */
async function probeNginxSite(slug: string, api: { listSites(): Promise<string[]> }): Promise<boolean | undefined> {
  try {
    return (await api.listSites()).includes(slug);
  } catch {
    return undefined;
  }
}

/** 项目健康聚合：容器状态 + HTTP 探测 + nginx conf 在位；nginx 判定可注入（M2-T2 #11 测试接缝，缺省 createNginx） */
export async function checkProjectHealth(
  project: DeployYaml,
  opts: { docker?: DockerApi; runner?: Runner; nginx?: { listSites(): Promise<string[]> } },
): Promise<ProjectHealth> {
  const runner = opts.runner ?? run;
  const docker = opts.docker ?? createDocker(runner);
  const containers = await findProjectContainers(docker, project.name, { services: project.services });
  const http = project.healthUrl ? await httpProbe(project.healthUrl) : undefined;
  const nginxPresent = await probeNginxSite(project.name, opts.nginx ?? createNginx(runner));
  return { name: project.name, containers, http, nginxPresent };
}
