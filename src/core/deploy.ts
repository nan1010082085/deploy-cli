import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { run, type ExecResult, type Runner } from './exec';
import { createDocker, execFailureMessage, type DockerApi } from './docker';
import { createNginx, type NginxApi, type NginxSiteSpec } from './nginx';
import { generateCompose } from './project';
import { findProjectContainers, httpProbe } from './health';
import type { DeployYaml } from './types';

/** 流水线步骤：R10 裁定在 brief 冻结接口上扩 'post'（上线后钩子，health 之后） */
export type StepName = 'update' | 'pre' | 'build' | 'up' | 'nginx' | 'health' | 'post';

/** 流水线进度事件：line 在 start=命令原文、在 fail=失败信息（命令原文+stderr 摘要）；ok 不带 line */
export interface DeployEvent {
  step: StepName;
  status: 'start' | 'ok' | 'fail';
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
 * 部署流水线（失败即停）：update(git pull) → pre → build → up → nginx → health → post(R10 上线后钩子)。
 * 步骤跳过口径：update 仅 deploy.update==='git-pull' 时执行（缺省/none 跳过）；pre/post 无钩子跳过；
 * static 型跳过 build/up（自定义 build 也不跑）；image 型无自定义 build 跳过 build（compose 文件在 up 步才生成）；
 * nginx 在 applyNginx!==false 且有 nginx 配置时执行；health 在有 healthUrl 或非 static 型时执行。
 * 某步失败（含 Runner reject：spawn 失败/超时）→ 该步 fail 事件 + 后续步骤绝不执行。
 */
export async function runDeploy(project: DeployYaml, opts: DeployOptions): Promise<DeployResult> {
  const runner = opts.runner ?? run;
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
        writeFileSync(resolve(opts.cwd, upFile), generateCompose(project), 'utf-8');
      }
      expectOk(await docker.composeUp(opts.cwd, upFile), 'docker', ['compose', '-f', upFile, 'up', '-d']);
    });
    if (stopped) return stopped;
  }

  if ((opts.applyNginx ?? true) && project.nginx) {
    const stopped = await step('nginx', undefined, async () => {
      const api = opts.nginx ?? createNginx(runner);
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
        const containers = await findProjectContainers(docker, project.name);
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
