import { ref, type Ref } from 'vue';
import { loadConfig } from '../../core/config';
import { listProjects, type RegisteredProject } from '../../core/project';
import type { DeployYaml } from '../../core/types';
import type { AppConfig } from '../../types';

/** Projects 面板行 ViewModel（NAME/PATH/TYPE/ERROR 四列） */
export interface ProjectRowVm {
  name: string;
  path: string;
  /** compose | image | static；坏配置降级 '-' */
  type: DeployYaml['type'] | '-';
  /** ERROR 列：坏配置原因（loadProject 报错原文） */
  error?: string;
}

export interface UseProjectsOpts {
  /** 注册表读取（默认 loadConfig；测试注入） */
  load?: () => AppConfig;
}

export interface UseProjectsReturn {
  readonly rows: Ref<ProjectRowVm[]>;
  /** 注册表级错误（config.json 损坏等）；行级坏配置走 row.error */
  readonly error: Ref<string | undefined>;
  refresh(): void;
}

/** RegisteredProject → 行 VM：坏配置降级 type '-' + ERROR 列（listProjects 已做单行降级） */
function toRow(project: RegisteredProject): ProjectRowVm {
  return {
    name: project.name,
    path: project.path,
    type: project.config?.type ?? '-',
    error: project.error,
  };
}

/**
 * Projects 面板数据面（M2-T5）：core（loadConfig+listProjects）→ 响应式 ViewModel。
 * 组件只吃 VM；注册表读取失败降级为单行错误提示，不抛。
 */
export function useProjects(opts: UseProjectsOpts = {}): UseProjectsReturn {
  const rows = ref<ProjectRowVm[]>([]);
  const error = ref<string | undefined>(undefined);

  function refresh(): void {
    try {
      const cfg = opts.load ? opts.load() : loadConfig();
      rows.value = listProjects(cfg).map(toRow);
      error.value = undefined;
    } catch (err) {
      rows.value = [];
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  return { rows, error, refresh };
}
