import { doctor } from './commands/doctor';

const USAGE = `用法:
  deploy-cli            启动交互式 TUI
  deploy-cli tui        启动交互式 TUI
  deploy-cli doctor     环境自检`;

/** CLI 子命令分发，返回退出码 */
export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  switch (command) {
    case 'doctor':
      return await doctor();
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
