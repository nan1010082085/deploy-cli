import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deploy } from './commands/deploy';
import { doctor } from './commands/doctor';
import { logs } from './commands/logs';
import { nginx } from './commands/nginx';
import { project } from './commands/project';
import { ps } from './commands/ps';
import { status } from './commands/status';

const USAGE = `用法:
  deploy-cli            启动交互式 TUI
  deploy-cli tui        启动交互式 TUI
  deploy-cli --tui-next 启动交互式 TUI（兼容别名，与缺省行为相同）
  deploy-cli doctor     环境自检
  deploy-cli ps         列出容器（--help 看示例）
  deploy-cli logs       查看容器日志（--help 看示例）
  deploy-cli project    项目注册表：list / add / remove（--help 看示例）
  deploy-cli nginx      站点配置：apply / remove / list（--help 看示例）
  deploy-cli deploy     执行部署流水线（--help 看示例）
  deploy-cli status     项目健康状态聚合（--help 看示例）
  deploy-cli --version  输出版本号（-V 同义）`;

const PKG_NAME = '@dongnanyang/deploy-cli';

/** 读取 package.json version（M2-T2 #13）：自当前模块逐级向上找本包 package.json（构建产物 dist/ 与测试 src/ 均成立） */
function readVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      try {
        const pkg = JSON.parse(readFileSync(file, 'utf-8')) as { name?: unknown; version?: unknown };
        if (pkg.name === PKG_NAME && typeof pkg.version === 'string') return pkg.version;
      } catch {
        // 继续向上找
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'unknown';
}

/** CLI 子命令分发，返回退出码 */
export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  switch (command) {
    case 'doctor':
      return await doctor();
    case 'ps':
      return await ps(argv.slice(1));
    case 'logs':
      return await logs(argv.slice(1));
    case 'project':
      return await project(argv.slice(1));
    case 'nginx':
      return await nginx(argv.slice(1));
    case 'deploy':
      return await deploy(argv.slice(1));
    case 'status':
      return await status(argv.slice(1));
    case '--version':
    case '-V':
      console.log(readVersion());
      return 0;
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return 0;
    default:
      console.error(`未知命令: ${command ?? ''}`);
      console.error(USAGE);
      return 1;
  }
}
