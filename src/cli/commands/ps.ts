import { createDocker, type DockerApi } from '../../core/docker';
import { containerBelongsToProject } from '../../core/health';
import { loadConfig } from '../../core/config';
import type { ProjectConfig } from '../../types';

export interface PsCliOptions {
  docker?: DockerApi;
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 项目注册表（默认读 ~/.deploy-cli/config.json 的 projects） */
  projects?: () => ProjectConfig[];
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
    let nameFilter: string | undefined;
    if (projectName !== undefined) {
      const projects = options.projects ?? (() => loadConfig().projects);
      const project = projects().find((p) => p.name === projectName);
      if (!project) {
        error(`未找到项目: ${projectName}（请检查 ~/.deploy-cli/config.json 的 projects 注册表）`);
        return 1;
      }
      nameFilter = project.name;
    }

    const listOpts: { all?: boolean; name?: string } = {};
    if (all) listOpts.all = true;
    if (nameFilter) listOpts.name = nameFilter;

    const containers = await docker.listContainers(listOpts);
    // 终审 M1：docker --filter name= 是子串匹配（`app` 会误伤 `myapp`/`application`），
    // 与 status/deploy（containerBelongsToProject/findProjectContainers）同口径做精确名归属后过滤
    const rows =
      projectName === undefined ? containers : containers.filter((c) => containerBelongsToProject(c.name, projectName));
    log('NAME\tIMAGE\tSTATE\tPORTS');
    for (const container of rows) {
      log(`${container.name}\t${container.image}\t${container.state}\t${container.ports}`);
    }
    return 0;
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
