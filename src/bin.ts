import { runEntry } from './entry';

// 入口分发收拢在 src/entry.ts（F12：一处 switch 管 tui/--tui-next/未来 --legacy-tui/子命令）
await runEntry();

export {};
