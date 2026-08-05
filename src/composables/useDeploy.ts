import { ref, type Ref } from 'vue';
import { discoverScripts, runDeployScript, saveScriptResult } from '../lib/deploy-runner';
import type { AppConfig, DeployScript, LogEntry } from '../types';

export function useDeploy(config: AppConfig, logs: Ref<LogEntry[]>) {
  const scripts = ref<DeployScript[]>([]);
  const running = ref<string | null>(null);

  function log(level: LogEntry['level'], message: string) {
    logs.value.push({
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      level,
      message,
    });
  }

  function scan() {
    const all: DeployScript[] = [];
    for (const project of config.projects) {
      const found = discoverScripts(project);
      all.push(...found);
    }
    scripts.value = all;
    log('info', `扫描完成: ${config.projects.length} 个项目, ${all.length} 个脚本`);
  }

  function run(script: DeployScript, args: string[] = []) {
    const key = `${script.project}/${script.name}`;
    if (running.value) {
      log('warn', `已有脚本在运行: ${running.value}`);
      return;
    }

    running.value = key;
    log('info', `▸ ${key}${args.length ? ' ' + args.join(' ') : ''}`);

    runDeployScript(
      script,
      args,
      (line) => {
        logs.value.push({
          time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          level: 'info',
          message: `  ${line}`,
        });
      },
      (code) => {
        const success = code === 0;
        saveScriptResult(script, success);
        log(success ? 'success' : 'error', `${success ? '✓' : '✗'} ${key} ${success ? '完成' : `失败 (exit ${code})`}`);
        running.value = null;
      },
    );
  }

  return { scripts, running, scan, run };
}
