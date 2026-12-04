import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { run, type ExecResult, type Runner } from './exec';
import { createDocker, execFailureMessage, type DockerApi } from './docker';
import { createNginx, type NginxApi, type NginxSiteSpec } from './nginx';
import { expandPath } from './config';
import { COMPOSE_MARKER, generateCompose, hasComposeMarker } from './project';
import { findProjectContainers, httpProbe } from './health';
import type { DeployYaml } from './types';
import type { DeployScript, ProjectConfig } from '../types';

/** 流水线步骤：R10 裁定在 brief 冻结接口上扩 'post'（上线后钩子，health 之后） */
export type StepName = 'update' | 'pre' | 'build' | 'up' | 'nginx' | 'health' | 'post';

/** 流水线进度事件：line 在 start=命令原文、在 fail=失败信息（命令原文+stderr 摘要）、在 warn=提示文案；ok 不带 line */
export interface DeployEvent {
  step: StepName;
  status: 'start' | 'ok' | 'fail' | 'warn';
  line?: string;
}

export interface DeployOptions {
  cwd: string;
  onEvent: (e: DeployEvent) => void;
  applyNginx?: boolean; // 缺省 true
  runner?: Runner;
  docker?: DockerApi;
  nginx?: NginxApi;
}

export interface DeployResult {
  ok: boolean;
  failedStep?: StepName;
}

/** deploy.yaml → NginxSiteSpec（slug=项目 name）；custom 型缺 certPath/keyPath 来源，暂不支持 */
export function buildSpec(d: DeployYaml, noSsl: boolean): NginxSiteSpec {
  if (!d.nginx) {
    throw new Error(`项目 ${d.name} 未配置 nginx（deploy.yaml 缺 nginx 段）`);
  }
  const ssl = noSsl ? 'none' : d.nginx.ssl;
  if (ssl === 'custom') {
    throw new Error('ssl:custom 需要 certPath/keyPath，deploy.yaml 暂不支持；请改用 ssl:acme 或 ssl:none');
  }
  const spec: NginxSiteSpec = { slug: d.name, serverName: d.nginx.domain, ssl };
  if (d.type === 'static') {
    spec.root = d.root;
  } else {
    if (!d.nginx.upstream) {
      throw new Error(`项目 ${d.name} 为 ${d.type} 型，缺少 nginx.upstream（代理目标，如 127.0.0.1:3000）`);
    }
    spec.upstream = d.nginx.upstream;
  }
  return spec;
}

/** 非零退出码 → 抛失败信息（命令原文 + stderr 摘要，可附提示） */
function expectOk(result: ExecResult, cmd: string, args: string[], hint?: string): void {
  if (result.code !== 0) {
    throw new Error(`${execFailureMessage(cmd, args, result)}${hint ? `；${hint}` : ''}`);
  }
}

/**
 * 流水线步超时（终审 M1 明文落定：全部步骤都挂超时，不保留「构建步不设超时、靠 Ctrl-C」的无超时步——
 * git pull 挂起不得永久挂死流水线；超时走 ExecError，消息含 stderr 摘要）。
 * 长步 600s：update(git pull)/pre/post 钩子（可能跑迁移）/build/up（docker 构建与镜像拉取耗时不可控），
 * docker 子进程（含 health 步的 docker ps 查询）同为 600s；
 * 短步 120s：nginx 配置下发（nginx -t / reload / acme 签发）。
 */
const STEP_TIMEOUT_LONG_MS = 600_000;
const STEP_TIMEOUT_SHORT_MS = 120_000;

/**
 * 部署流水线（失败即停）：update(git pull) → pre → build → up → nginx → health → post(R10 上线后钩子)。
 * 步骤跳过口径：update 仅 deploy.update==='git-pull' 时执行（缺省/none 跳过）；pre/post 无钩子跳过；
 * static 型跳过 build/up（自定义 build 也不跑）；image 型无自定义 build 跳过 build（compose 文件在 up 步才生成）；
 * nginx 在 applyNginx!==false 且有 nginx 配置时执行；health 在有 healthUrl 或非 static 型时执行。
 * 某步失败（含 Runner reject：spawn 失败/超时）→ 该步 fail 事件 + 后续步骤绝不执行。
 */
export async function runDeploy(project: DeployYaml, opts: DeployOptions): Promise<DeployResult> {
  const rawRunner = opts.runner ?? run;
  /** 给 shell-out 挂默认超时（终审 M1 防挂起）：调用方显式传 timeoutMs 时以其为准 */
  const withTimeout = (ms: number): Runner => (cmd, args, o = {}) => rawRunner(cmd, args, { ...o, timeoutMs: o.timeoutMs ?? ms });
  const runner = withTimeout(STEP_TIMEOUT_LONG_MS);
  const docker = opts.docker ?? createDocker(runner);
  const emit = opts.onEvent;

  /** 包裹单步：start → fn → ok；fn 抛错 → fail 事件 + 停（返回结果由调用方 return） */
  async function step(name: StepName, startLine: string | undefined, fn: () => Promise<void>): Promise<DeployResult | undefined> {
    emit({ step: name, status: 'start', line: startLine });
    try {
      await fn();
    } catch (error) {
      const line = error instanceof Error ? error.message : String(error);
      emit({ step: name, status: 'fail', line });
      return { ok: false, failedStep: name };
    }
    emit({ step: name, status: 'ok' });
    return undefined;
  }

  const gitArgs = ['-C', opts.cwd, 'pull'];
  if (project.deploy?.update === 'git-pull') {
    const stopped = await step('update', `git ${gitArgs.join(' ')}`, async () => {
      expectOk(await runner('git', gitArgs), 'git', gitArgs, '非 git 目录或拉取失败；如无需自动更新请改 deploy.update: none');
    });
    if (stopped) return stopped;
  }

  const pre = project.deploy?.pre ?? [];
  if (pre.length > 0) {
    const stopped = await step('pre', undefined, async () => {
      for (const cmd of pre) {
        expectOk(await runner('bash', ['-c', cmd]), 'bash', ['-c', cmd]);
      }
    });
    if (stopped) return stopped;
  }

  const composeFile = project.composeFile ?? 'docker-compose.yml';
  const customBuild = project.deploy?.build;
  // M2-T2 #12：static 型 deploy.build 会被静默忽略——改为显式 warn，提示改用 pre 钩子（USAGE 同步注明）
  if (project.type === 'static' && customBuild !== undefined) {
    emit({
      step: 'build',
      status: 'warn',
      line: 'static 型项目不执行 build，deploy.build 已忽略；如需构建步骤请改用 deploy.pre 钩子',
    });
  }
  // static 无容器不构建；image 无 Dockerfile（compose 文件 up 步才生成），仅自定义 build 有意义
  if (project.type !== 'static' && (customBuild !== undefined || project.type === 'compose')) {
    const stopped = await step('build', customBuild ?? `docker compose -f ${composeFile} build`, async () => {
      if (customBuild !== undefined) {
        expectOk(await runner('bash', ['-c', customBuild]), 'bash', ['-c', customBuild]);
      } else {
        expectOk(await docker.composeBuild(opts.cwd, composeFile), 'docker', ['compose', '-f', composeFile, 'build']);
      }
    });
    if (stopped) return stopped;
  }

  if (project.type !== 'static') {
    // image 型托管生成：deploy.yaml 是事实源，每次部署生成 docker-compose.yml 再 up（同一文件）
    const upFile = project.type === 'image' ? 'docker-compose.yml' : composeFile;
    const stopped = await step('up', `docker compose -f ${upFile} up -d`, async () => {
      if (project.type === 'image') {
        // 终审 M1 护栏：既有同名文件非 deploy-cli 生成（无 marker 头）→ 拒绝覆盖，防绑架项目文件
        const target = resolve(opts.cwd, upFile);
        if (existsSync(target) && !hasComposeMarker(readFileSync(target, 'utf-8'))) {
          throw new Error(
            `${upFile} 已存在且非 deploy-cli 生成（缺 marker 头 "${COMPOSE_MARKER}"），拒绝覆盖；请改名/移走该文件，或改用 compose 型项目`,
          );
        }
        writeFileSync(target, generateCompose(project), 'utf-8');
      }
      expectOk(await docker.composeUp(opts.cwd, upFile), 'docker', ['compose', '-f', upFile, 'up', '-d']);
    });
    if (stopped) return stopped;
  }

  if ((opts.applyNginx ?? true) && project.nginx) {
    const stopped = await step('nginx', undefined, async () => {
      const api = opts.nginx ?? createNginx(withTimeout(STEP_TIMEOUT_SHORT_MS));
      await api.applySite(buildSpec(project, false));
    });
    if (stopped) return stopped;
  }

  if (project.healthUrl !== undefined || project.type !== 'static') {
    const stopped = await step('health', project.healthUrl, async () => {
      if (project.healthUrl) {
        const probe = await httpProbe(project.healthUrl);
        if (!probe.ok) {
          throw new Error(`健康探测失败: ${project.healthUrl}: ${probe.error ?? `HTTP ${probe.status}`}`);
        }
      }
      if (project.type !== 'static') {
        // R15①：services 口径闭合（spec 6.1 全语义）——部署 health 判定与 status 面板同口径，只看声明服务（缺省=全部）
        const containers = await findProjectContainers(docker, project.name, { services: project.services });
        if (!containers.some((c) => c.state === 'running')) {
          throw new Error(`无运行中容器: ${project.name}（docker ps 未见 running 状态容器）`);
        }
      }
    });
    if (stopped) return stopped;
  }

  // R10：post = 上线后钩子（Deployer/Capistrano 语义），health 之后执行，失败 failedStep:'post'
  const post = project.deploy?.post ?? [];
  if (post.length > 0) {
    const stopped = await step('post', undefined, async () => {
      for (const cmd of post) {
        expectOk(await runner('bash', ['-c', cmd]), 'bash', ['-c', cmd]);
      }
    });
    if (stopped) return stopped;
  }

  return { ok: true };
}

// ---------- deploy/ 目录脚本（v0.1.0 deploy-runner 并入，M2-T7 迁移非重写） ----------
// 模块边界注记：spec 6.5「deploy/ 目录脚本保留为项目自定义动作入口」——扫描/执行语义原样自
// src/lib/deploy-runner.ts 迁入（归 deploy 域），Scripts 面板（useScripts）为唯一消费方。

/** 扫描项目的部署脚本（v0.1.0 discoverScripts 迁移：*.sh 按名排序，目录不存在=空表） */
export function discoverScripts(project: ProjectConfig): DeployScript[] {
  const projectPath = expandPath(project.path);
  const deployPath = resolve(projectPath, project.deployDir);

  let files: string[];
  try {
    files = readdirSync(deployPath);
  } catch {
    return [];
  }

  return files
    .filter((f) => f.endsWith('.sh'))
    .map((f) => ({
      project: project.name,
      name: f,
      path: join(deployPath, f),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 执行部署脚本（v0.1.0 runDeployScript 迁移：cwd=deploy 目录，stdout/stderr 逐行回调，exit 回调收尾） */
export function runDeployScript(
  script: DeployScript,
  args: string[],
  onOutput: (line: string) => void,
  onExit: (code: number | null) => void,
): void {
  // 脚本路径: projectPath/deploy/script.sh
  // cwd 设为 deploy 目录，与直接 `cd deploy && bash deploy.sh` 行为一致
  const cwd = dirname(script.path);

  const child = spawn('bash', [script.name, ...args], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  const handleStream = (stream: NodeJS.ReadableStream) => {
    let buffer = '';
    stream.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) onOutput(line);
      }
    });
    stream.on('end', () => {
      if (buffer.trim()) onOutput(buffer);
    });
  };

  handleStream(child.stdout);
  handleStream(child.stderr);

  child.on('exit', onExit);
}

/** 记录脚本执行结果（v0.1.0 saveScriptResult 迁移：就地更新 lastRun/lastResult） */
export function saveScriptResult(script: DeployScript, success: boolean): void {
  script.lastRun = new Date().toISOString();
  script.lastResult = success ? 'success' : 'fail';
}
