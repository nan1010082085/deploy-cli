import { ref, type Ref } from 'vue';
import { loadConfig } from '../../core/config';
import { discoverScripts, runDeployScript, saveScriptResult } from '../../core/deploy';
import type { AppConfig, DeployScript } from '../../types';
import { useLogs } from './useLogs';

export interface UseScriptsOpts {
  /** 配置读取（默认 loadConfig；测试注入） */
  load?: () => AppConfig;
  /** 脚本执行（默认 core runDeployScript；测试注入） */
  run?: typeof runDeployScript;
}

export interface UseScriptsReturn {
  /** 脚本行（ScriptsPanel 浮层的 ViewModel；lastRun/lastResult 就地回写） */
  readonly rows: Ref<DeployScript[]>;
  /** 运行中脚本 key（project/name）；null=空闲（同一时刻仅一个脚本——v0.1.0 等价） */
  readonly running: Ref<string | null>;
  /** 扫描 deploy/ 目录：带 name=只扫该项目（R20 浮层=项目动作）；缺省=全部项目（旧能力保留） */
  scan(name?: string): void;
  /** 执行脚本（旧 Enter 空参 / p 传参，R21 确认后到达）；Promise 在脚本进程退出时落定 */
  run(script: DeployScript, args?: string[]): Promise<void>;
}

/**
 * Scripts 面板数据面（M2-T7，自 v0.1.0 useDeploy + deploy-runner 迁移）：
 * 扫描各项目 deploy/ 目录 → 行；执行走 core runDeployScript，输出/结果日志口径与 v0.1.0 逐字一致。
 */
export function useScripts(opts: UseScriptsOpts = {}): UseScriptsReturn {
  const { info, success, warn, error: logError } = useLogs();
  const load = opts.load ?? loadConfig;
  const rows = ref<DeployScript[]>([]);
  const running = ref<string | null>(null);

  function scan(name?: string): void {
    // R24：操作时重读配置（对齐 useProjects/useDeployRun 模式）——创建时一次性快照会在会话内
    // 向导新建项目后过期（scan(name) 报「0 个项目」，需重启 TUI）
    const config = load();
    const projects = name === undefined ? config.projects : config.projects.filter((p) => p.name === name);
    const all: DeployScript[] = [];
    for (const project of projects) {
      all.push(...discoverScripts(project));
    }
    rows.value = all;
    info(`扫描完成: ${projects.length} 个项目, ${all.length} 个脚本`);
  }

  function run(script: DeployScript, args: string[] = []): Promise<void> {
    const key = `${script.project}/${script.name}`;
    if (running.value !== null) {
      warn(`已有脚本在运行: ${running.value}`);
      return Promise.resolve();
    }

    running.value = key;
    info(`▸ ${key}${args.length ? ' ' + args.join(' ') : ''}`);

    return new Promise<void>((settle) => {
      (opts.run ?? runDeployScript)(
        script,
        args,
        (line) => {
          info(`  ${line}`);
        },
        (code) => {
          const ok = code === 0;
          saveScriptResult(script, ok);
          if (ok) {
            success(`✓ ${key} 完成`);
          } else {
            logError(`✗ ${key} 失败 (exit ${code})`);
          }
          running.value = null;
          settle();
        },
      );
    });
  }

  return { rows, running, scan, run };
}
