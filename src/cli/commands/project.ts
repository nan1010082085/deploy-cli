import { expandPath, loadConfig, saveConfig } from '../../core/config';
import { addProject, listProjects, removeProject } from '../../core/project';
import type { AppConfig } from '../../types';

export interface ProjectCliOptions {
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 注册表读取（默认 loadConfig） */
  load?: () => AppConfig;
  /** 注册表写回（默认 saveConfig） */
  save?: (config: AppConfig) => void;
}

const USAGE = `用法: deploy-cli project <list|add|remove> [参数]

子命令:
  list            列出已注册项目（NAME/PATH/TYPE/ERROR）
  add <path>      读取 <path>/deploy.yaml 并注册项目
  remove <name>   注销项目

示例:
  deploy-cli project list
  deploy-cli project add ~/my-app
  deploy-cli project remove my-app`;

/** 项目注册表管理：list / add / remove；返回退出码 */
export async function project(args: string[], options: ProjectCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const load = options.load ?? loadConfig;
  const save = options.save ?? saveConfig;

  const [sub, ...rest] = args;
  if (sub === '-h' || sub === '--help') {
    log(USAGE);
    return 0;
  }
  if (sub === undefined) {
    error('缺少子命令');
    error(USAGE);
    return 1;
  }

  try {
    switch (sub) {
      case 'list': {
        if (rest.length > 0) {
          error(`未知参数: ${rest.join(' ')}`);
          error(USAGE);
          return 1;
        }
        const rows = listProjects(load());
        log('NAME\tPATH\tTYPE\tERROR');
        for (const row of rows) {
          log(`${row.name}\t${row.path}\t${row.config?.type ?? '-'}\t${row.error ?? ''}`);
        }
        return 0;
      }
      case 'add': {
        const raw = rest[0];
        if (raw === undefined || rest.length > 1) {
          error('add 需要且仅需要一个 <path> 参数');
          error(USAGE);
          return 1;
        }
        const dir = expandPath(raw);
        const cfg = addProject(load(), dir);
        save(cfg);
        const entry = cfg.projects[cfg.projects.length - 1]!;
        log(`已注册项目: ${entry.name} → ${entry.path}`);
        return 0;
      }
      case 'remove': {
        const name = rest[0];
        if (name === undefined || rest.length > 1) {
          error('remove 需要且仅需要一个 <name> 参数');
          error(USAGE);
          return 1;
        }
        const cfg = removeProject(load(), name);
        save(cfg);
        log(`已注销项目: ${name}`);
        return 0;
      }
      default:
        error(`未知子命令: ${sub}`);
        error(USAGE);
        return 1;
    }
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
