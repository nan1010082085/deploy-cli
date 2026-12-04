import { loadConfig } from '../../core/config';
import { listProjects, type RegisteredProject } from '../../core/project';
import { checkProjectHealth, type ProjectHealth } from '../../core/health';
import type { Runner } from '../../core/exec';
import type { DockerApi } from '../../core/docker';
import type { AppConfig } from '../../types';

export interface StatusCliOptions {
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 注册表读取（默认 loadConfig） */
  load?: () => AppConfig;
  runner?: Runner;
  docker?: DockerApi;
  /** nginx conf 判定（默认 createNginx；测试注入，M2-T2 #11） */
  nginx?: { listSites(): Promise<string[]> };
}

const USAGE = `用法: deploy-cli status [project]

聚合项目健康状态（容器 / HTTP 探测 / nginx conf）：
  CONTAINERS  运行中/总数 容器（含已停止）
  HTTP        healthUrl 探测结果（2xx=状态码，失败=FAIL，未配置=-）
  NGINX       deploy-cli 站点 conf 在位（✓ 在 / ✗ 不在 / - 未知）

退出码（契约）:
  0  命令成功（表格已输出）——退出码不反映健康，健康与否看表内 FAIL/✗ 行
  1  命令失败（参数错误 / 项目未注册 / 注册表损坏）；行级失败降级展示，不影响退出码

示例:
  deploy-cli status
  deploy-cli status my-app`;

/** ProjectHealth → 表格行（CONTAINERS/HTTP/NGINX 三列） */
function formatRow(health: ProjectHealth): string {
  const total = health.containers.length;
  const running = health.containers.filter((c) => c.state === 'running').length;
  const containers = total === 0 ? '无容器' : `${running}/${total} running`;
  const http = health.http === undefined ? '-' : health.http.ok ? String(health.http.status) : 'FAIL';
  const nginx = health.nginxPresent === undefined ? '-' : health.nginxPresent ? '✓' : '✗';
  return `${health.name}\t${containers}\t${http}\t${nginx}`;
}

/** 状态聚合命令：status [project]；返回退出码 */
export async function status(args: string[], options: StatusCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const load = options.load ?? loadConfig;

  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '-h' || arg === '--help') {
      log(USAGE);
      return 0;
    }
    if (arg.startsWith('-')) {
      error(`未知参数: ${arg}`);
      error(USAGE);
      return 1;
    }
    positional.push(arg);
  }
  if (positional.length > 1) {
    error('status 至多接受一个 [project] 参数');
    error(USAGE);
    return 1;
  }

  try {
    let rows: RegisteredProject[];
    if (positional.length === 1) {
      const name = positional[0];
      const row = listProjects(load()).find((r) => r.name === name);
      if (!row) {
        error(`未找到项目: ${name}（先 deploy-cli project add 注册）`);
        return 1;
      }
      rows = [row];
    } else {
      rows = listProjects(load());
    }

    log('NAME\tCONTAINERS\tHTTP\tNGINX');
    for (const row of rows) {
      if (!row.config) {
        error(`项目配置不可用: ${row.name}: ${row.error ?? ''}`);
        log(`${row.name}\t配置不可用\t-\t-`);
        continue;
      }
      // M2-T2 #10：单项目异常按行降级（标错行、继续），不得一坏全断
      try {
        log(
          formatRow(
            await checkProjectHealth(row.config, {
              docker: options.docker,
              runner: options.runner,
              nginx: options.nginx,
            }),
          ),
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        error(`项目健康检查失败: ${row.name}: ${reason}`);
        log(`${row.name}\t检查失败\t-\t-`);
      }
    }
    return 0;
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
