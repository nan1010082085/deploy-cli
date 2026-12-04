import { describe, it, expect } from 'vitest';
import { resolveEntry } from '../src/entry';

describe('入口分发（F12 收拢：一处 switch）', () => {
  it('无参/`tui`/`--tui-next` → 新 TUI（T7 切默认：迁移等价后新 TUI 成默认入口）', () => {
    expect(resolveEntry([])).toBe('tui');
    expect(resolveEntry(['tui'])).toBe('tui');
    expect(resolveEntry(['tui', 'extra'])).toBe('tui');
    expect(resolveEntry(['--tui-next'])).toBe('tui'); // 预览开关过渡为别名
  });

  it('--legacy-tui → 旧 TUI 临时开关（T8 终验后定去留）', () => {
    expect(resolveEntry(['--legacy-tui'])).toBe('legacy-tui');
    expect(resolveEntry(['--legacy-tui', 'extra'])).toBe('legacy-tui');
  });

  it('子命令/版本/帮助 → cli（委托 cli.main，含未知命令报错路径）', () => {
    expect(resolveEntry(['ps'])).toBe('cli');
    expect(resolveEntry(['--version'])).toBe('cli');
    expect(resolveEntry(['help'])).toBe('cli');
    expect(resolveEntry(['--tui-nex'])).toBe('cli'); // 拼错开关走 cli 报未知命令，不误进 TUI
    expect(resolveEntry(['--legacy-tu'])).toBe('cli');
    expect(resolveEntry(['deploy', 'my-app'])).toBe('cli');
  });
});
