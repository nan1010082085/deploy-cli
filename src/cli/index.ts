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
  deploy-cli doctor     环境自检
  deploy-cli ps         列出容器（--help 看示例）
  deploy-cli logs       查看容器日志（--help 看示例）
  deploy-cli project    项目注册表：list / add / remove（--help 看示例）
  deploy-cli nginx      站点配置：apply / remove / list（--help 看示例）
  deploy-cli deploy     执行部署流水线（--help 看示例）
  deploy-cli status     项目健康状态聚合（--help 看示例）`;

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
