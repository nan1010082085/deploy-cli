/**
 * 入口分发层（F12 收拢）：TUI 变体开关与子命令委托归一处 switch，不再散落。
 * - `tui`/无参 → 旧 TUI（默认不切，切默认在 Task 7）
 * - `--tui-next` → 新 TUI 预览（M2-T4 起）
 * - 未来 `--legacy-tui` → 旧 TUI 显式开关（Task 7 切默认后保留，Task 8 决定退役）
 * - 其余 argv → cli 子命令（委托 cli.main）
 */
export type EntryTarget = 'tui' | 'tui-next' | 'cli';

/** 入口分发判定（纯函数）：argv[0] 决定目标，其余参数原样留给对应入口 */
export function resolveEntry(argv: string[]): EntryTarget {
  switch (argv[0]) {
    case undefined:
    case 'tui':
      return 'tui';
    case '--tui-next':
      return 'tui-next';
    // 未来: case '--legacy-tui': return 'tui';
    default:
      return 'cli';
  }
}

/** 执行入口分发：TUI 变体各自挂载；cli 子命令返回退出码写入 process.exitCode */
export async function runEntry(argv: string[] = process.argv.slice(2)): Promise<void> {
  switch (resolveEntry(argv)) {
    case 'tui':
      await import('./main');
      break;
    case 'tui-next':
      await import('./tui/main');
      break;
    case 'cli': {
      const cli = await import('./cli/index');
      process.exitCode = await cli.main(argv);
      break;
    }
  }
}
