import { spawn } from 'child_process';
import { readdirSync } from 'fs';
import { resolve, join, dirname } from 'path';
import { expandPath } from './config';
import type { DeployScript, ProjectConfig } from '../types';

/** 扫描项目的部署脚本 */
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

/** 执行部署脚本 */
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

/** 记录脚本执行结果 */
export function saveScriptResult(script: DeployScript, success: boolean): void {
  script.lastRun = new Date().toISOString();
  script.lastResult = success ? 'success' : 'fail';
}
