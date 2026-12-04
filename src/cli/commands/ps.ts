import { createDocker, type DockerApi } from '../../core/docker';
import { findProjectContainers } from '../../core/health';
import { loadConfig } from '../../core/config';
import { loadProject } from '../../core/project';
import type { ProjectConfig } from '../../types';

export interface PsCliOptions {
  docker?: DockerApi;
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 项目注册表（默认读 ~/.deploy-cli/config.json 的 projects） */
  projects?: () => ProjectConfig[];
  /** R15① services 口径闭合（spec 6.1）：项目声明服务读取（默认读项目 deploy.yaml，可注入测试） */
  servicesOf?: (project: ProjectConfig) => string[] | undefined;
}

/** R15①：services 真相源=项目 deploy.yaml（spec 6.1）；读不到/坏配置降级不过滤（ps 是诊断工具，不因坏配置拒列容器） */
function declaredServices(project: ProjectConfig, options: PsCliOptions): string[] | undefined {
  if (options.servicesOf) return options.servicesOf(project);
  try {
    return loadProject(project.path).services;
  } catch {
    return undefined;
  }
}

const USAGE = `用法: deploy-cli ps [--all] [--project <项目名>]

选项:
  --all               含已停止的容器
  --project <项目名>  按配置注册表中的项目名过滤容器

示例:
  deploy-cli ps
  deploy-cli ps --all
  deploy-cli ps --project my-app`;

/** 列出容器：NAME\tIMAGE\tSTATE\tPORTS；返回退出码 */
export async function ps(args: string[], options: PsCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));

  let all = false;
  let projectName: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      log(USAGE);
      return 0;
    }
    if (arg === '--all') {
      all = true;
      continue;
    }
    if (arg === '--project') {
      const value = args[++i];
      if (value === undefined || value === '') {
        error('缺少 --project 的项目名参数');
        error(USAGE);
        return 1;
      }
      projectName = value;
      continue;
    }
    error(`未知参数: ${arg}`);
    error(USAGE);
    return 1;
  }

  const docker = options.docker ?? createDocker();
  try {
    if (projectName !== undefined) {
      const projects = options.projects ?? (() => loadConfig().projects);
      const project = projects().find((p) => p.name === projectName);
      if (!project) {
        error(`未找到项目: ${projectName}（请检查 ~/.deploy-cli/config.json 的 projects 注册表）`);
        return 1;
      }
      // M2-T2 #14：--project 路径与 status/deploy 共用 findProjectContainers（all 可选，口径一致）；
      // 其内含精确名归属后过滤（docker --filter name= 是子串匹配，`app` 会误伤 `myapp`/`application`）
      // R15①：services 同口径过滤（声明服务来自 deploy.yaml，与 status/deploy 一致）
      const rows = await findProjectContainers(docker, project.name, { all, services: declaredServices(project, options) });
      log('NAME\tIMAGE\tSTATE\tPORTS');
      for (const container of rows) {
        log(`${container.name}\t${container.image}\t${container.state}\t${container.ports}`);
      }
      return 0;
    }

    const listOpts: { all?: boolean } = {};
    if (all) listOpts.all = true;
    const containers = await docker.listContainers(listOpts);
    log('NAME\tIMAGE\tSTATE\tPORTS');
    for (const container of containers) {
      log(`${container.name}\t${container.image}\t${container.state}\t${container.ports}`);
    }
    return 0;
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
