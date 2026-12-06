import { ref, type Ref } from 'vue';
import { loadConfig } from '../../core/config';
import { checkProjectHealth, type ProjectHealth } from '../../core/health';
import type { DockerApi } from '../../core/docker';
import type { Runner } from '../../core/exec';
import { listProjects, type RegisteredProject } from '../../core/project';
import type { AppConfig } from '../../types';
import { logsRunner } from './useLogs';

/** Status 面板行 ViewModel（NAME/CONTAINERS/HTTP/NGINX 四列，口径同 CLI status 表格） */
export interface HealthRowVm {
  name: string;
  /** 无容器 | n/m running | 配置不可用 | 检查失败 */
  containers: string;
  /** - | <状态码> | FAIL */
  http: string;
  /** - | ✓ | ✗ */
  nginx: string;
  /** 单行降级原因（完整文案，同 CLI status 的 error 行口径）；正常行缺省 */
  error?: string;
}

export interface UseHealthOpts {
  /** 注册表读取（默认 loadConfig；测试注入） */
  load?: () => AppConfig;
  docker?: DockerApi;
  runner?: Runner;
  /** nginx conf 判定（默认 createNginx；测试注入，同 CLI status 的接缝） */
  nginx?: { listSites(): Promise<string[]> };
}

export interface UseHealthReturn {
  readonly rows: Ref<HealthRowVm[]>;
  /** 注册表级错误（config.json 损坏等） */
  readonly error: Ref<string | undefined>;
  refresh(): Promise<void>;
}

/** ProjectHealth → 三列单元格（复刻 CLI status formatRow 口径） */
function toRow(health: ProjectHealth): HealthRowVm {
  const total = health.containers.length;
  const running = health.containers.filter((c) => c.state === 'running').length;
  return {
    name: health.name,
    containers: total === 0 ? '无容器' : `${running}/${total} running`,
    http: health.http === undefined ? '-' : health.http.ok ? String(health.http.status) : 'FAIL',
    nginx: health.nginxPresent === undefined ? '-' : health.nginxPresent ? '✓' : '✗',
  };
}

/** 坏配置行降级（口径同 CLI status：`项目配置不可用: <name>: <reason>`） */
function configErrorRow(project: RegisteredProject): HealthRowVm {
  const reason = project.error ?? '';
  return {
    name: project.name,
    containers: '配置不可用',
    http: '-',
    nginx: '-',
    error: `项目配置不可用: ${project.name}: ${reason}`,
  };
}

/** 单项目检查失败降级（M2-T2 #10 的 UI 面：`检查失败` 行 + 继续，口径同 CLI status） */
function checkErrorRow(name: string, reason: string): HealthRowVm {
  return {
    name,
    containers: '检查失败',
    http: '-',
    nginx: '-',
    error: `项目健康检查失败: ${name}: ${reason}`,
  };
}

/**
 * Status 面板数据面（M2-T5）：逐项目 checkProjectHealth 聚合 → 响应式行列表。
 * 单项目异常按行降级（配置不可用/检查失败行 + 继续），不得一坏全断（M2-T2 #10）。
 */
export function useHealth(opts: UseHealthOpts = {}): UseHealthReturn {
  const rows = ref<HealthRowVm[]>([]);
  const error = ref<string | undefined>(undefined);

  /** 过期刷新丢弃（HTTP 探测可达数秒，快速连刷不得交错回写） */
  let seq = 0;

  async function rowFor(project: RegisteredProject): Promise<HealthRowVm> {
    if (!project.config) return configErrorRow(project);
    try {
      const health = await checkProjectHealth(project.config, {
        docker: opts.docker,
        // 成功 stderr 回放走 useLogs.warn（polish #3 TUI 接线；注入 runner 优先）
        runner: opts.runner ?? logsRunner(),
        nginx: opts.nginx,
      });
      return toRow(health);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return checkErrorRow(project.name, reason);
    }
  }

  async function refresh(): Promise<void> {
    const my = ++seq;
    let projects: RegisteredProject[];
    try {
      projects = listProjects(opts.load ? opts.load() : loadConfig());
      if (my !== seq) return; // 过期刷新：load 抛错/成功均不得回写（T5#4 seq 判定）
      error.value = undefined;
    } catch (err) {
      // T5#4：抛错分支同过 seq 判定——过期刷新的异常不得清空 rows/覆盖 error
      if (my !== seq) return;
      rows.value = [];
      error.value = err instanceof Error ? err.message : String(err);
      return;
    }
    const out: HealthRowVm[] = [];
    for (const project of projects) {
      if (my !== seq) return;
      out.push(await rowFor(project));
      // 增量回写：探测慢时先出先到的行
      if (my === seq) rows.value = [...out];
    }
  }

  return { rows, error, refresh };
}
