import { describe, it, expect } from 'vitest';
import { resolveEntry } from '../src/entry';

describe('入口分发（F12 收拢：一处 switch）', () => {
  it('无参/`tui` → 旧 TUI（默认不切，Task 7 才切默认）', () => {
    expect(resolveEntry([])).toBe('tui');
    expect(resolveEntry(['tui'])).toBe('tui');
    expect(resolveEntry(['tui', 'extra'])).toBe('tui');
  });

  it('--tui-next → 新 TUI 预览入口', () => {
    expect(resolveEntry(['--tui-next'])).toBe('tui-next');
  });

  it('子命令/版本/帮助 → cli（委托 cli.main，含未知命令报错路径）', () => {
    expect(resolveEntry(['ps'])).toBe('cli');
    expect(resolveEntry(['--version'])).toBe('cli');
    expect(resolveEntry(['help'])).toBe('cli');
    expect(resolveEntry(['--tui-nex'])).toBe('cli'); // 拼错开关走 cli 报未知命令，不误进 TUI
    expect(resolveEntry(['deploy', 'my-app'])).toBe('cli');
  });
});
