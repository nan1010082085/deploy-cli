import { run, execFailureMessage, type ExecResult, type Runner } from './exec';

/** 失败信息统一文案（M2-T2 #2 壳统一）：实现在 core/exec，此处再导出保持既有导入路径 */
export { execFailureMessage };

/** docker 调用默认超时（F5：docker daemon 挂起不得永久挂死 CLI），与流水线 600s 长步档同口径；--follow 流式豁免 */
export const DOCKER_TIMEOUT_MS = 600_000;

/** 容器摘要（docker ps 一行） */
export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  /** 容器 labels（M2-T3 归属 label 化）；docker ps 无 Labels 或为空时缺省（归属回退名称匹配） */
  labels?: Record<string, string>;
}

/** 逐行回调：stream 为输出流标签（M2-T2 #3：stderr 行可路由 error sink），旧 (l) => void 实现不受影响 */
export type DockerOnLine = (l: string, stream?: 'stdout' | 'stderr') => void;

export interface DockerApi {
  listContainers(o?: { all?: boolean; name?: string }): Promise<ContainerInfo[]>;
  /** signal（polish #7，只增不破）：abort 停止跟随（杀 docker logs 进程树，以 code 130 落定） */
  logs(idOrName: string, o?: { tail?: number; follow?: boolean; onLine?: DockerOnLine; signal?: AbortSignal }): Promise<ExecResult>;
  composeUp(cwd: string, composeFile: string, o?: { build?: boolean; onLine?: DockerOnLine }): Promise<ExecResult>;
  composeDown(cwd: string, composeFile: string, o?: { onLine?: DockerOnLine }): Promise<ExecResult>;
  composeBuild(cwd: string, composeFile: string, o?: { onLine?: DockerOnLine }): Promise<ExecResult>;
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

/** 把 Runner 的 (line, stream) 回调适配为 DockerApi 的 onLine（M2-T2 #3：stream 标签透传，不再丢弃） */
function adaptOnLine(onLine?: DockerOnLine): ((line: string, stream: 'stdout' | 'stderr') => void) | undefined {
  return onLine ? (line, stream) => onLine(line, stream) : undefined;
}

/** docker ps 的 Labels 字段 → 标签表（M2-T3）：模板渲染为逗号分隔 "k=v" 串，个别版本输出对象；空/缺失 → undefined */
function parseLabels(raw: unknown): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  if (typeof raw === 'string') {
    for (const pair of raw.split(',')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      out[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  } else if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) out[key] = String(value);
  }
  return Object.keys(out).length > 0 ? out : undefined;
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
    labels: parseLabels(raw.Labels),
  };
}

/** 以 shell-out 方式实现的 docker 操作集合 */
export function createDocker(runner: Runner = run): DockerApi {
  /** F5 防挂起：docker 调用默认挂 DOCKER_TIMEOUT_MS；调用方显式 timeoutMs 优先 */
  const withTimeout: Runner = (cmd, args, o = {}) => runner(cmd, args, { ...o, timeoutMs: o.timeoutMs ?? DOCKER_TIMEOUT_MS });
  return {
    async listContainers(o) {
      const args = ['ps'];
      if (o?.all) args.push('-a');
      if (o?.name) args.push('--filter', `name=${o.name}`);
      args.push('--format', '{{json .}}');
      const result = await withTimeout('docker', args);
      if (result.code !== 0) {
        throw new Error(execFailureMessage('docker', args, result));
      }
      return result.stdout
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map(parseContainerLine);
    },

    async logs(idOrName, o) {
      // --follow 流式长连不挂超时（F5 明文豁免），其余同 600s 档；signal 透传给 runner（跟随可中止）
      return await runner('docker', logsArgs(idOrName, o), {
        onLine: adaptOnLine(o?.onLine),
        signal: o?.signal,
        ...(o?.follow ? {} : { timeoutMs: DOCKER_TIMEOUT_MS }),
      });
    },

    async composeUp(cwd, composeFile, o) {
      const args = ['compose', '-f', composeFile, 'up', '-d'];
      if (o?.build) args.push('--build');
      return await withTimeout('docker', args, { cwd, onLine: adaptOnLine(o?.onLine) });
    },

    async composeDown(cwd, composeFile, o) {
      return await withTimeout('docker', ['compose', '-f', composeFile, 'down'], { cwd, onLine: adaptOnLine(o?.onLine) });
    },

    async composeBuild(cwd, composeFile, o) {
      return await withTimeout('docker', ['compose', '-f', composeFile, 'build'], { cwd, onLine: adaptOnLine(o?.onLine) });
    },

    async restart(idOrName) {
      return await withTimeout('docker', ['restart', idOrName]);
    },

    async stop(idOrName) {
      return await withTimeout('docker', ['stop', idOrName]);
    },

    async remove(idOrName, o) {
      const args = ['rm'];
      if (o?.force) args.push('--force');
      args.push(idOrName);
      return await withTimeout('docker', args);
    },
  };
}
