import { expandPath, loadConfig } from '../../core/config';
import { listProjects } from '../../core/project';
import { runDeploy, type DeployEvent } from '../../core/deploy';
import type { Runner } from '../../core/exec';
import type { DockerApi } from '../../core/docker';
import type { NginxApi } from '../../core/nginx';
import type { AppConfig } from '../../types';

export interface DeployCliOptions {
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 注册表读取（默认 loadConfig） */
  load?: () => AppConfig;
  runner?: Runner;
  docker?: DockerApi;
  nginx?: NginxApi;
  /** 是否交互终端（默认 process.stdin.isTTY）；非 TTY 部署必须显式 --yes */
  isTTY?: boolean;
}

const USAGE = `用法: deploy-cli deploy <project> [--yes] [--no-nginx]

选项:
  --yes        非交互环境（无 TTY）下确认执行部署
  --no-nginx   跳过 nginx 站点配置步骤

流水线: update(git pull) → pre 钩子 → build → up → nginx → health → post 钩子（失败即停）

说明:
  deploy 不支持 --no-ssl（nginx 步按 deploy.yaml 的 nginx.ssl 执行）；如需 HTTP-only，请用 deploy-cli nginx apply <project> --no-ssl
  static 型不执行 build/up（deploy.build 会被忽略并提示）；如需构建步骤请用 deploy.pre 钩子

示例:
  deploy-cli deploy my-app
  deploy-cli deploy my-app --yes
  deploy-cli deploy my-app --yes --no-nginx`;

/** 流水线事件 → 输出行：start=命令原文/开始、ok=✓、fail=✗+失败信息、warn=⚠+提示（M2-T2 #12） */
function formatEvent(e: DeployEvent): string {
  if (e.status === 'ok') return `[${e.step}] ✓`;
  if (e.status === 'fail') return `[${e.step}] ✗ ${e.line ?? ''}`;
  if (e.status === 'warn') return `[${e.step}] ⚠ ${e.line ?? ''}`;
  return `[${e.step}] ${e.line ?? '开始'}`;
}

/** 部署流水线命令：deploy <project> [--yes] [--no-nginx]；返回退出码 */
export async function deploy(args: string[], options: DeployCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const load = options.load ?? loadConfig;

  let yes = false;
  let noNginx = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '-h' || arg === '--help') {
      log(USAGE);
      return 0;
    }
    if (arg === '--yes') {
      yes = true;
      continue;
    }
    if (arg === '--no-nginx') {
      noNginx = true;
      continue;
    }
    if (arg.startsWith('-')) {
      error(`未知参数: ${arg}`);
      error(USAGE);
      return 1;
    }
    positional.push(arg);
  }
  const name = positional[0];
  if (name === undefined || positional.length > 1) {
    error('deploy 需要且仅需要一个 <project> 参数');
    error(USAGE);
    return 1;
  }

  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY);
  if (!isTTY && !yes) {
    error('非交互环境（无 TTY）下部署必须显式确认：请加 --yes（deploy-cli deploy <project> --yes）');
    return 1;
  }

  try {
    const row = listProjects(load()).find((r) => r.name === name);
    if (!row) {
      error(`未找到项目: ${name}（先 deploy-cli project add 注册）`);
      return 1;
    }
    if (!row.config) {
      error(`项目配置不可用: ${name}: ${row.error ?? ''}`);
      return 1;
    }

    const result = await runDeploy(row.config, {
      cwd: expandPath(row.path),
      onEvent: (e) => log(formatEvent(e)),
      applyNginx: !noNginx,
      runner: options.runner,
      docker: options.docker,
      nginx: options.nginx,
    });
    if (!result.ok) {
      error(`部署失败: ${name}（步骤: ${result.failedStep}）`);
      return 1;
    }
    log(`部署完成: ${name}`);
    return 0;
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
