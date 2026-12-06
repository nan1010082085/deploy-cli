import { ref, type Ref } from 'vue';
import { expandPath, loadConfig } from '../../core/config';
import { listProjects } from '../../core/project';
import { runDeploy, type DeployEvent, type DeployResult, type StepName } from '../../core/deploy';
import type { AppConfig } from '../../types';
import { logsRunner, useLogs, LOGS_LIMIT } from './useLogs';

/** 流水线步骤条顺序（R10）：update→pre→build→up→nginx→health→post，与 core StepName 一一对应 */
export const DEPLOY_STEPS: readonly StepName[] = ['update', 'pre', 'build', 'up', 'nginx', 'health', 'post'];

/** 步骤条中文文案 */
export const STEP_LABELS: Record<StepName, string> = {
  update: 'update 更新（git pull）',
  pre: 'pre 前置钩子',
  build: 'build 构建',
  up: 'up 启动容器',
  nginx: 'nginx 站点配置',
  health: 'health 健康检查',
  post: 'post 后置钩子',
};

/**
 * 步骤状态：pending 待执行 / running 进行中 / ok 成功 / fail 失败 / skipped 跳过。
 * 失败即停：fail 步之后的步骤全部标 skipped（视觉呈现「跳过」）；成功收尾时配置跳过的步骤同样标 skipped。
 */
export type StepStatus = 'pending' | 'running' | 'ok' | 'fail' | 'skipped';

export interface StepVm {
  key: StepName;
  label: string;
  status: StepStatus;
}

export interface UseDeployRunOpts {
  /** 注册表读取（默认 loadConfig；测试注入） */
  load?: () => AppConfig;
  /** 部署执行面（默认 core runDeploy；测试注入） */
  run?: typeof runDeploy;
}

export interface UseDeployRunReturn {
  /** 当前/最近一次部署的项目名（无部署=undefined，面板显示空态） */
  readonly projectName: Ref<string | undefined>;
  readonly steps: Ref<StepVm[]>;
  readonly running: Ref<boolean>;
  readonly done: Ref<'ok' | 'fail' | undefined>;
  readonly failedStep: Ref<StepName | undefined>;
  /** 步骤日志流（面板实时渲染；全量日志同步进 useLogs → Output 面板） */
  readonly lines: Ref<string[]>;
  start(name: string): Promise<void>;
}

/** 流水线事件 → 日志行（CLI deploy formatEvent 同口径） */
function formatEvent(e: DeployEvent): string {
  if (e.status === 'ok') return `[${e.step}] ✓`;
  if (e.status === 'fail') return `[${e.step}] ✗ ${e.line ?? ''}`;
  if (e.status === 'warn') return `[${e.step}] ⚠ ${e.line ?? ''}`;
  return `[${e.step}] ${e.line ?? '开始'}`;
}

/**
 * Deploy 面板数据面（M2-T6）：runDeploy 事件流 → 步骤条 ViewModel + 实时日志流。
 * 失败即停：fail 步之后的 pending 步骤标「跳过」；成功收尾时配置跳过（未执行）步骤同样标「跳过」。
 * 启动入口=Projects 面板 d（App 接线）；运行中拒绝二次 start（防重复部署）。
 */
export function useDeployRun(opts: UseDeployRunOpts = {}): UseDeployRunReturn {
  const { info, success, warn, error: logError } = useLogs();
  const projectName = ref<string | undefined>(undefined);
  const steps = ref<StepVm[]>(DEPLOY_STEPS.map((key) => ({ key, label: STEP_LABELS[key], status: 'pending' })));
  const running = ref(false);
  const done = ref<'ok' | 'fail' | undefined>(undefined);
  const failedStep = ref<StepName | undefined>(undefined);
  const lines = ref<string[]>([]);

  /** fail 之后（含 fail 步自身之后）的 pending 步骤标跳过（失败即停视觉呈现） */
  function skipAfter(step: StepName): void {
    const idx = DEPLOY_STEPS.indexOf(step);
    for (let i = idx + 1; i < steps.value.length; i++) {
      const vm = steps.value[i]!;
      if (vm.status === 'pending') vm.status = 'skipped';
    }
  }

  function onEvent(e: DeployEvent): void {
    const line = formatEvent(e);
    lines.value.push(line);
    // 环形截断（Rec 5，LOGS_LIMIT 同款）：长部署日志流无上限会撑爆内存/渲染，只丢最旧行
    if (lines.value.length > LOGS_LIMIT) lines.value.splice(0, lines.value.length - LOGS_LIMIT);
    const vm = steps.value.find((s) => s.key === e.step);
    if (e.status === 'start') {
      if (vm) vm.status = 'running';
      info(line);
    } else if (e.status === 'ok') {
      if (vm) vm.status = 'ok';
      info(line);
    } else if (e.status === 'warn') {
      warn(line); // warn 不改步骤状态（如 static 型 build 忽略提示）
    } else {
      if (vm) vm.status = 'fail';
      skipAfter(e.step);
      logError(line);
    }
  }

  async function start(name: string): Promise<void> {
    if (running.value) {
      warn(`已有部署在运行: ${projectName.value ?? ''}，忽略新请求: ${name}`);
      return;
    }
    const row = listProjects(opts.load ? opts.load() : loadConfig()).find((r) => r.name === name);
    if (!row) {
      logError(`未找到项目: ${name}（先在 Projects 面板按 n 创建，或 deploy-cli project add 注册）`);
      return;
    }
    if (!row.config) {
      logError(`项目配置不可用: ${name}: ${row.error ?? ''}`);
      return;
    }

    projectName.value = name;
    steps.value = DEPLOY_STEPS.map((key) => ({ key, label: STEP_LABELS[key], status: 'pending' }));
    done.value = undefined;
    failedStep.value = undefined;
    lines.value = [];
    running.value = true;
    info(`开始部署: ${name}（${row.path}）`);

    try {
      const result: DeployResult = await (opts.run ?? runDeploy)(row.config, {
        cwd: expandPath(row.path),
        onEvent,
        // 成功 stderr 回放走 useLogs.warn（polish #3 TUI 接线，经 runner 贯穿各步骤 shell-out）
        runner: logsRunner(),
      });
      if (result.ok) {
        done.value = 'ok';
        success(`部署完成: ${name}`);
      } else {
        done.value = 'fail';
        failedStep.value = result.failedStep;
        if (result.failedStep !== undefined) skipAfter(result.failedStep);
        logError(`部署失败: ${name}（步骤: ${result.failedStep ?? '未知'}）`);
      }
    } catch (err) {
      // runDeploy 内部把步骤异常转 fail 事件；此处兜底 onEvent/外围异常，不留「进行中」悬挂
      done.value = 'fail';
      logError(`部署异常: ${name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      // 收尾清扫：不再执行的步骤（配置跳过/失败即停残余）一律标「跳过」，不留「待执行」悬空
      for (const vm of steps.value) if (vm.status === 'pending') vm.status = 'skipped';
      running.value = false;
    }
  }

  return { projectName, steps, running, done, failedStep, lines, start };
}
