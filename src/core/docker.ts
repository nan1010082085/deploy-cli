import { run, type ExecResult, type Runner } from './exec';

/** 容器摘要（docker ps 一行） */
export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
}

export interface DockerApi {
  listContainers(o?: { all?: boolean; name?: string }): Promise<ContainerInfo[]>;
  logs(idOrName: string, o?: { tail?: number; follow?: boolean; onLine?: (l: string) => void }): Promise<ExecResult>;
  composeUp(cwd: string, composeFile: string, o?: { build?: boolean; onLine?: (l: string) => void }): Promise<ExecResult>;
  composeDown(cwd: string, composeFile: string, o?: { onLine?: (l: string) => void }): Promise<ExecResult>;
  composeBuild(cwd: string, composeFile: string, o?: { onLine?: (l: string) => void }): Promise<ExecResult>;
  restart(idOrName: string): Promise<ExecResult>;
  stop(idOrName: string): Promise<ExecResult>;
  remove(idOrName: string, o?: { force?: boolean }): Promise<ExecResult>;
}

/** docker logs 的完整参数（CLI 报错展示与实际执行共用同一构造，保证命令原文一致） */
export function logsArgs(idOrName: string, o?: { tail?: number; follow?: boolean }): string[] {
  const args = ['logs'];
  if (o?.tail !== undefined) args.push('--tail', String(o.tail));
  if (o?.follow) args.push('--follow');
  args.push(idOrName);
  return args;
}

/** 失败信息：命令原文 + exit 码 + stderr 摘要（优先 error/fatal/failed 行，无则取尾部 3 行——docker compose 等工具把进度打在 stderr 前部，取前 3 行会挤掉真错误） */
export function execFailureMessage(cmd: string, args: string[], result: ExecResult): string {
  const lines = result.stderr
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '');
  const errors = lines.filter((line) => /error|fatal|failed/i.test(line));
  const summary = (errors.length > 0 ? errors.slice(-3) : lines.slice(-3)).join(' ');
  return `命令失败: ${[cmd, ...args].join(' ')}（exit ${result.code}）${summary ? `: ${summary}` : '（stderr 无输出）'}`;
}

/** 把 Runner 的 (line, stream) 回调适配为 DockerApi 的 (l) => void */
function adaptOnLine(onLine?: (l: string) => void): ((line: string, stream: 'stdout' | 'stderr') => void) | undefined {
  return onLine ? (line) => onLine(line) : undefined;
}

/** docker ps 一行 json → ContainerInfo；兼容真实 docker 的 ID 大写键与 brief 的 Id */
function parseContainerLine(line: string): ContainerInfo {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`解析 docker ps 输出失败: ${line}: ${reason}`);
  }
  return {
    id: String(raw.ID ?? raw.Id ?? ''),
    name: String(raw.Names ?? ''),
    image: String(raw.Image ?? ''),
    state: String(raw.State ?? ''),
    status: String(raw.Status ?? ''),
    ports: String(raw.Ports ?? ''),
  };
}

/** 以 shell-out 方式实现的 docker 操作集合 */
export function createDocker(runner: Runner = run): DockerApi {
  return {
    async listContainers(o) {
      const args = ['ps'];
      if (o?.all) args.push('-a');
      if (o?.name) args.push('--filter', `name=${o.name}`);
      args.push('--format', '{{json .}}');
      const result = await runner('docker', args);
      if (result.code !== 0) {
        throw new Error(execFailureMessage('docker', args, result));
      }
      return result.stdout
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map(parseContainerLine);
    },

    async logs(idOrName, o) {
      return await runner('docker', logsArgs(idOrName, o), { onLine: adaptOnLine(o?.onLine) });
    },

    async composeUp(cwd, composeFile, o) {
      const args = ['compose', '-f', composeFile, 'up', '-d'];
      if (o?.build) args.push('--build');
      return await runner('docker', args, { cwd, onLine: adaptOnLine(o?.onLine) });
    },

    async composeDown(cwd, composeFile, o) {
      return await runner('docker', ['compose', '-f', composeFile, 'down'], { cwd, onLine: adaptOnLine(o?.onLine) });
    },

    async composeBuild(cwd, composeFile, o) {
      return await runner('docker', ['compose', '-f', composeFile, 'build'], { cwd, onLine: adaptOnLine(o?.onLine) });
    },

    async restart(idOrName) {
      return await runner('docker', ['restart', idOrName]);
    },

    async stop(idOrName) {
      return await runner('docker', ['stop', idOrName]);
    },

    async remove(idOrName, o) {
      const args = ['rm'];
      if (o?.force) args.push('--force');
      args.push(idOrName);
      return await runner('docker', args);
    },
  };
}
