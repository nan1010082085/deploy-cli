import { ref, type Ref } from 'vue';
import { createDocker, type ContainerInfo, type DockerApi } from '../../core/docker';
import type { ExecResult } from '../../core/exec';
import { logsRunner, useLogs } from './useLogs';

/** Containers 面板行 ViewModel（NAME/IMAGE/STATE/PORTS 四列） */
export interface ContainerRowVm {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
}

export interface UseContainersOpts {
  /** docker 调用面（默认 createDocker()；测试注入） */
  docker?: DockerApi;
}

export interface UseContainersReturn {
  readonly rows: Ref<ContainerRowVm[]>;
  /** 列表加载错误（docker 不可用等）；单行降级提示用 */
  readonly error: Ref<string | undefined>;
  /** 当前日志跟随中的容器名（无跟随 = undefined） */
  readonly following: Ref<string | undefined>;
  refresh(): Promise<void>;
  restart(idOrName: string): Promise<ExecResult>;
  stop(idOrName: string): Promise<ExecResult>;
  remove(idOrName: string, o?: { force?: boolean }): Promise<ExecResult>;
  /**
   * 日志跟随（M2-T5）：tail 200 + follow，core 流式行走 useLogs pushLine（M2-T2 #3 sink 归宿），
   * Output 面板即为归宿。同一时间只允许一路跟随，防多路 follow 泄漏。
   */
  followLogs(idOrName: string): Promise<void>;
  /** 停止跟随（polish #7）：abort 贯穿 docker.logs（杀 docker logs 进程树），followLogs 随之落定 */
  stopFollowLogs(): void;
}

/** docker ps 一行 → 行 VM（字段透传，展示裁剪在组件） */
function toRow(c: ContainerInfo): ContainerRowVm {
  return { id: c.id, name: c.name, image: c.image, state: c.state, status: c.status, ports: c.ports };
}

/**
 * Containers 面板数据面（M2-T5）：DockerApi → 响应式 ViewModel + 破坏性动作执行面。
 * 破坏性动作（restart/stop/remove）的二次确认在 ContainersPanel（ConfirmModal）；此处只执行。
 */
export function useContainers(opts: UseContainersOpts = {}): UseContainersReturn {
  /** 缺省 docker 走 logsRunner（成功 stderr 回放进 useLogs.warn，防 console.warn 打穿 TUI 画面） */
  const docker = (): DockerApi => opts.docker ?? createDocker(logsRunner());
  const rows = ref<ContainerRowVm[]>([]);
  const error = ref<string | undefined>(undefined);
  const following = ref<string | undefined>(undefined);
  const { info, warn, error: logError, pushLine } = useLogs();

  /** 过期刷新丢弃（快速切面板/连按 f 不得交错回写） */
  let seq = 0;

  /** 当前跟随的 abort 句柄（polish #7）：stopFollowLogs 经此贯穿 docker.logs */
  let followAbort: AbortController | undefined;

  async function refresh(): Promise<void> {
    const my = ++seq;
    try {
      // all 口径含已停止容器（与 ps --all 一致）：stopped 容器也要能 restart/remove
      const list = (await docker().listContainers({ all: true })).map(toRow);
      if (my !== seq) return;
      rows.value = list;
      error.value = undefined;
    } catch (err) {
      if (my !== seq) return;
      rows.value = [];
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function followLogs(idOrName: string): Promise<void> {
    if (following.value !== undefined) {
      warn(`已在跟随容器 ${following.value} 的日志，忽略新请求: ${idOrName}`);
      return;
    }
    const controller = new AbortController();
    followAbort = controller;
    following.value = idOrName;
    info(`跟随容器日志: ${idOrName}（tail 200 + follow，Output 面板查看；再按 l 停止跟随）`);
    try {
      const result = await docker().logs(idOrName, {
        tail: 200,
        follow: true,
        onLine: pushLine,
        signal: controller.signal,
      });
      // abort 是用户主动停止，不算中断/失败
      if (controller.signal.aborted) info(`已停止跟随容器日志: ${idOrName}`);
      else if (result.code !== 0) logError(`容器日志跟随中断: ${idOrName}（exit ${result.code}）`);
    } catch (err) {
      if (controller.signal.aborted) {
        info(`已停止跟随容器日志: ${idOrName}`);
      } else {
        const reason = err instanceof Error ? err.message : String(err);
        logError(`容器日志跟随失败: ${idOrName}: ${reason}`);
      }
    } finally {
      if (followAbort === controller) followAbort = undefined;
      following.value = undefined;
    }
  }

  function stopFollowLogs(): void {
    followAbort?.abort();
  }

  return {
    rows,
    error,
    following,
    refresh,
    restart: (idOrName) => docker().restart(idOrName),
    stop: (idOrName) => docker().stop(idOrName),
    remove: (idOrName, o) => docker().remove(idOrName, o),
    followLogs,
    stopFollowLogs,
  };
}
