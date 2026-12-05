import { describe, it, expect, vi } from 'vitest';
import { resolveEntry } from '../src/entry';
import { main } from '../src/cli/index';

describe('入口分发（F12 收拢终态：一处 switch）', () => {
  it('无参/`tui`/`--tui-next` → 新 TUI（M2-T8 旧 UI 退役后唯一 TUI）', () => {
    expect(resolveEntry([])).toBe('tui');
    expect(resolveEntry(['tui'])).toBe('tui');
    expect(resolveEntry(['tui', 'extra'])).toBe('tui');
    expect(resolveEntry(['--tui-next'])).toBe('tui'); // 兼容别名（1.0.0 定稿保留）
  });

  it('⑥ 退役/拼错开关 → cli 报未知命令路径，不误进 TUI（--legacy-tui 已随旧 UI 同版删除）', () => {
    expect(resolveEntry(['--legacy-tui'])).toBe('cli');
    expect(resolveEntry(['--legacy-tui', 'extra'])).toBe('cli');
    expect(resolveEntry(['--tui-nex'])).toBe('cli'); // 拼错开关走 cli 报未知命令
    expect(resolveEntry(['--legacy-tu'])).toBe('cli');
  });

  it('子命令/版本/帮助 → cli（委托 cli.main，含未知命令报错路径）', () => {
    expect(resolveEntry(['ps'])).toBe('cli');
    expect(resolveEntry(['--version'])).toBe('cli');
    expect(resolveEntry(['help'])).toBe('cli');
    expect(resolveEntry(['deploy', 'my-app'])).toBe('cli');
  });

  it('⑥ 行为闭环（Minor#3）：cli.main 对退役/拼错开关返回 1 且报未知命令（退出码断言）', async () => {
    const errs: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      errs.push(String(line));
    });
    try {
      expect(await main(['--legacy-tui'])).toBe(1);
      expect(await main(['--legacy-tui', 'extra'])).toBe(1);
      expect(await main(['--legacy-tu'])).toBe(1);
      expect(await main(['--tui-nex'])).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(errs.join('\n')).toContain('未知命令: --legacy-tui');
    expect(errs.join('\n')).toContain('未知命令: --tui-nex');
  });
});
