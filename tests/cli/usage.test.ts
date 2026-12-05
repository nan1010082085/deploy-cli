import { describe, it, expect, vi } from 'vitest';
import { main } from '../../src/cli/index';

/** 捕获 console.log（USAGE 走全局 console，子命令各自注入 writer 不在此列） */
async function usageText(): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  try {
    const code = await main(['--help']);
    return { code, text: lines.join('\n') };
  } finally {
    spy.mockRestore();
  }
}

describe('cli USAGE 文档面（T4#6：--tui-next 入 USAGE）', () => {
  it('--help 退出 0 且用法含全部入口：TUI/tui/--tui-next/子命令/--version', async () => {
    const { code, text } = await usageText();

    expect(code).toBe(0);
    expect(text).toContain('deploy-cli            启动交互式 TUI');
    expect(text).toContain('deploy-cli tui        启动交互式 TUI');
    expect(text).toContain('deploy-cli --tui-next 启动交互式 TUI（兼容别名，与缺省行为相同）');
    for (const cmd of ['doctor', 'ps', 'logs', 'project', 'nginx', 'deploy', 'status']) {
      expect(text).toContain(`deploy-cli ${cmd}`);
    }
    expect(text).toContain('deploy-cli --version');
  });
});
