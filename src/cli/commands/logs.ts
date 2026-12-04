import { createDocker, execFailureMessage, logsArgs, type DockerApi } from '../../core/docker';

export interface LogsCliOptions {
  docker?: DockerApi;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

const USAGE = `用法: deploy-cli logs <容器名> [--tail <行数>] [--follow]

选项:
  --tail <行数>  只显示最后 N 行（默认全部）
  --follow      持续跟随日志输出（Ctrl-C 退出）

示例:
  deploy-cli logs deploy-cli-test-echo --tail 5
  deploy-cli logs my-app --follow`;

/** 查看容器日志，逐行输出到 stdout；返回退出码 */
export async function logs(args: string[], options: LogsCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));

  let tail: number | undefined;
  let follow = false;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      log(USAGE);
      return 0;
    }
    if (arg === '--tail') {
      const value = args[++i];
      const parsed = Number(value);
      if (value === undefined || value === '' || !Number.isInteger(parsed) || parsed < 0) {
        error(`--tail 需要非负整数参数: ${value ?? ''}`);
        error(USAGE);
        return 1;
      }
      tail = parsed;
      continue;
    }
    if (arg === '--follow') {
      follow = true;
      continue;
    }
    if (arg.startsWith('-')) {
      error(`未知参数: ${arg}`);
      error(USAGE);
      return 1;
    }
    positionals.push(arg);
  }

  if (positionals.length !== 1) {
    error(positionals.length === 0 ? '缺少容器名参数' : `只支持一个容器名参数: ${positionals.join(' ')}`);
    error(USAGE);
    return 1;
  }
  const name = positionals[0]!;

  const docker = options.docker ?? createDocker();
  const logOpts = { tail, follow };
  try {
    // M2-T2 #3：stderr 行路由 error sink，stdout 行进 log
    const result = await docker.logs(name, {
      ...logOpts,
      onLine: (line, stream) => (stream === 'stderr' ? error(line) : log(line)),
    });
    if (result.code !== 0) {
      error(execFailureMessage('docker', logsArgs(name, logOpts), result));
      return 1;
    }
    return 0;
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
