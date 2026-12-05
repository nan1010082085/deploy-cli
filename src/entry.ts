/**
 * 入口分发层（F12 收拢终态）：TUI 变体开关与子命令委托归一处 switch，不再散落。
 * - `tui`/无参/`--tui-next` → 新 TUI（M2-T8 旧 UI 退役后唯一 TUI；`--tui-next` 为兼容别名——1.0.0 定稿：保留为兼容入口，与缺省行为相同）
 * - 其余 argv → cli 子命令（委托 cli.main；拼错/废弃开关走此路报未知命令，不误进 TUI）
 */
export type EntryTarget = 'tui' | 'cli';

/** 入口分发判定（纯函数）：argv[0] 决定目标，其余参数原样留给对应入口 */
export function resolveEntry(argv: string[]): EntryTarget {
  switch (argv[0]) {
    case undefined:
    case 'tui':
    case '--tui-next':
      return 'tui';
    default:
      return 'cli';
  }
}

/** 执行入口分发：TUI 挂载；cli 子命令返回退出码写入 process.exitCode */
export async function runEntry(argv: string[] = process.argv.slice(2)): Promise<void> {
  switch (resolveEntry(argv)) {
    case 'tui':
      await import('./tui/main');
      break;
    case 'cli': {
      const cli = await import('./cli/index');
      process.exitCode = await cli.main(argv);
      break;
    }
  }
}
