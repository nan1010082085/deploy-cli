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
  list [--json]   列出已注册项目（NAME/PATH/TYPE/ERROR；--json 输出结构化 JSON）
  add <path>      读取 <path>/deploy.yaml 并注册项目
  remove <name>   注销项目

示例:
  deploy-cli project list
  deploy-cli project list --json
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
  // F9：子命令级 -h/--help 识别（不得把 --help 当名字）
  if (rest.includes('-h') || rest.includes('--help')) {
    log(USAGE);
    return 0;
  }

  try {
    switch (sub) {
      case 'list': {
        // --json：RegisteredProject[] 结构化输出（name/path/type/error 四键，坏配置 type=null + error 原因）
        const unknown = rest.filter((a) => a !== '--json');
        if (unknown.length > 0) {
          error(`未知参数: ${unknown.join(' ')}`);
          error(USAGE);
          return 1;
        }
        const json = rest.includes('--json');
        const rows = listProjects(load());
        if (json) {
          log(
            JSON.stringify(
              rows.map((row) => ({
                name: row.name,
                path: row.path,
                type: row.config?.type ?? null,
                error: row.error ?? null,
              })),
              null,
              2,
            ),
          );
          return 0;
        }
        log('NAME\tPATH\tTYPE\tERROR');
        for (const row of rows) {
          // M2-T2 #5：错误信息（如 YAML 解析失败）常含多行上下文，折叠为单行保持表格形状
          const errorText = (row.error ?? '').replace(/\s+/g, ' ').trim();
          log(`${row.name}\t${row.path}\t${row.config?.type ?? '-'}\t${errorText}`);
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
        // M2-T2 #6（同 nginx remove）：拒绝 - 开头参数，不得当名字传进 removeProject
        const dash = rest.filter((a) => a.startsWith('-'));
        if (dash.length > 0) {
          error(`未知参数: ${dash.join(' ')}`);
          error(USAGE);
          return 1;
        }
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
