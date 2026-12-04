/**
 * 入口分发层（F12 收拢）：TUI 变体开关与子命令委托归一处 switch，不再散落。
 * - `tui`/无参 → 新 TUI（M2-T7 切默认：v0.1.0 旧 UI 能力已迁移等价）
 * - `--legacy-tui` → 旧 TUI 临时开关（T8 终验后定去留）
 * - `--tui-next` → 新 TUI 别名（预览期开关过渡保留，T8 一并定去留）
 * - 其余 argv → cli 子命令（委托 cli.main）
 */
export type EntryTarget = 'tui' | 'legacy-tui' | 'cli';

/** 入口分发判定（纯函数）：argv[0] 决定目标，其余参数原样留给对应入口 */
export function resolveEntry(argv: string[]): EntryTarget {
  switch (argv[0]) {
    case undefined:
    case 'tui':
    case '--tui-next':
      return 'tui';
    case '--legacy-tui':
      return 'legacy-tui';
    default:
      return 'cli';
  }
}

/** 执行入口分发：TUI 变体各自挂载；cli 子命令返回退出码写入 process.exitCode */
export async function runEntry(argv: string[] = process.argv.slice(2)): Promise<void> {
  switch (resolveEntry(argv)) {
    case 'tui':
      await import('./tui/main');
      break;
    case 'legacy-tui':
      await import('./main');
      break;
    case 'cli': {
      const cli = await import('./cli/index');
      process.exitCode = await cli.main(argv);
      break;
    }
  }
}
