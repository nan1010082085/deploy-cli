import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { project } from '../../src/cli/commands/project';
import { main } from '../../src/cli/index';
import type { AppConfig } from '../../src/types';

function emptyConfig(projects: AppConfig['projects'] = []): AppConfig {
  return { servers: [], tunnels: [], projects };
}

function tmpProject(yaml: string): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
  writeFileSync(resolve(dir, 'deploy.yaml'), yaml, 'utf-8');
  return dir;
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (l: string) => out.push(l), error: (l: string) => err.push(l) };
}

const GOOD_YAML = `name: deploy-cli-test
type: image
image: nginx:alpine
ports: ["127.0.0.1:18080:80"]
`;

describe('cli/project list', () => {
  it('输出 NAME/PATH/TYPE/ERROR 表：好项目显示类型，坏项目显示错误', async () => {
    const goodDir = tmpProject(GOOD_YAML);
    const badDir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-')); // 无 deploy.yaml
    const cfg = emptyConfig([
      { name: 'good', path: goodDir, deployDir: 'deploy' },
      { name: 'bad', path: badDir, deployDir: 'deploy' },
    ]);
    const { out, err, log, error } = capture();

    const code = await project(['list'], { log, error, load: () => cfg });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out[0]).toBe('NAME\tPATH\tTYPE\tERROR');
    expect(out[1]).toBe(`good\t${goodDir}\timage\t`);
    expect(out[2]).toContain(`bad\t${badDir}\t`);
    expect(out[2]).toContain('deploy.yaml');
  });

  it('注册表读取抛错（配置损坏）时干净报错退出 1，不裸崩', async () => {
    const { err, log, error } = capture();

    const code = await project(['list'], {
      log,
      error,
      load: () => {
        throw new Error('配置文件损坏（JSON 解析失败）: /root/.deploy-cli/config.json: Unexpected token');
      },
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('配置文件损坏');
  });

  it('ERROR 列多行折叠为单行（M2-T2 #5）', async () => {
    // YAML 解析错误信息自带多行上下文，折叠前会把表格行撑成多行
    const badDir = tmpProject('name: [a');
    const cfg = emptyConfig([{ name: 'bad', path: badDir, deployDir: 'deploy' }]);
    const { out, err, log, error } = capture();

    const code = await project(['list'], { log, error, load: () => cfg });

    expect(code).toBe(0);
    const row = out.find((l) => l.startsWith('bad\t'));
    expect(row).toBeDefined();
    expect(row).not.toContain('\n');
    expect(row).toContain('deploy.yaml');
  });
});

describe('cli/project list --json', () => {
  it('--json 输出 RegisteredProject[] 结构化 JSON（name/path/type/error）；默认 TSV 不变', async () => {
    const goodDir = tmpProject(GOOD_YAML);
    const badDir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-')); // 无 deploy.yaml
    const cfg = emptyConfig([
      { name: 'good', path: goodDir, deployDir: 'deploy' },
      { name: 'bad', path: badDir, deployDir: 'deploy' },
    ]);
    const { out, err, log, error } = capture();

    const code = await project(['list', '--json'], { log, error, load: () => cfg });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    const parsed = JSON.parse(out.join('\n')) as unknown[];
    expect(parsed).toEqual([
      { name: 'good', path: goodDir, type: 'image', error: null },
      { name: 'bad', path: badDir, type: null, error: expect.stringContaining('deploy.yaml') as unknown as string },
    ]);

    // 默认 TSV 锚不动：不带 --json 仍是表头+制表符行
    const tsv = capture();
    await project(['list'], { log: tsv.log, error: tsv.error, load: () => cfg });
    expect(tsv.out[0]).toBe('NAME\tPATH\tTYPE\tERROR');
  });

  it('--json 拒绝多余参数，报用法错误退出 1', async () => {
    const { err, log, error } = capture();

    const code = await project(['list', '--json', 'extra'], { log, error, load: () => emptyConfig() });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('用法');
  });

  it('help 用法含 --json 说明', async () => {
    const { out, log, error } = capture();
    await project(['--help'], { log, error, load: () => emptyConfig() });
    expect(out.join('\n')).toContain('--json');
  });
});

describe('cli/project add', () => {
  it('读取 deploy.yaml 注册并保存', async () => {
    const dir = tmpProject(GOOD_YAML);
    const saved: AppConfig[] = [];
    const { out, err, log, error } = capture();

    const code = await project(['add', dir], {
      log,
      error,
      load: () => emptyConfig(),
      save: (cfg) => saved.push(cfg),
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.projects).toHaveLength(1);
    expect(saved[0]!.projects[0]!.name).toBe('deploy-cli-test');
    expect(saved[0]!.projects[0]!.path).toBe(dir);
    expect(out.join('\n')).toContain('deploy-cli-test');
  });

  it('坏 deploy.yaml 干净报错退出 1 且不保存', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-')); // 无 deploy.yaml
    const saved: AppConfig[] = [];
    const { err, log, error } = capture();

    const code = await project(['add', dir], {
      log,
      error,
      load: () => emptyConfig(),
      save: (cfg) => saved.push(cfg),
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('deploy.yaml');
    expect(saved).toEqual([]);
  });

  it('缺 path 参数报用法错误', async () => {
    const { err, log, error } = capture();

    const code = await project(['add'], { log, error, load: () => emptyConfig() });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('用法');
  });
});

describe('cli/project remove', () => {
  it('注销项目并保存', async () => {
    const cfg = emptyConfig([{ name: 'deploy-cli-test', path: '/srv/x', deployDir: 'deploy' }]);
    const saved: AppConfig[] = [];
    const { out, err, log, error } = capture();

    const code = await project(['remove', 'deploy-cli-test'], {
      log,
      error,
      load: () => cfg,
      save: (c) => saved.push(c),
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(saved[0]!.projects).toEqual([]);
    expect(out.join('\n')).toContain('已注销项目: deploy-cli-test');
  });

  it('未找到项目报错退出 1', async () => {
    const { err, log, error } = capture();

    const code = await project(['remove', 'ghost'], {
      log,
      error,
      load: () => emptyConfig(),
      save: () => {},
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('ghost');
  });

  it('remove 识别 -h/--help 输出用法退出 0，不把 --help 当名字（F9）', async () => {
    const saved: AppConfig[] = [];
    const { out, err, log, error } = capture();

    for (const flag of ['-h', '--help']) {
      const code = await project(['remove', flag], {
        log,
        error,
        load: () => emptyConfig([{ name: 'deploy-cli-test', path: '/srv/x', deployDir: 'deploy' }]),
        save: (c) => saved.push(c),
      });
      expect(code).toBe(0);
    }
    expect(saved).toEqual([]);
    expect(out.join('\n')).toContain('用法');
    expect(err).toEqual([]);
  });

  it('remove 拒绝 - 开头参数（#6 同款处理）', async () => {
    const saved: AppConfig[] = [];
    const { err, log, error } = capture();

    for (const arg of ['--force', '-x']) {
      const code = await project(['remove', arg], {
        log,
        error,
        load: () => emptyConfig(),
        save: (c) => saved.push(c),
      });
      expect(code).toBe(1);
    }
    expect(saved).toEqual([]);
    expect(err.join('\n')).toContain('未知参数');
  });
});

describe('cli/project 用法与注册', () => {
  it('未知子命令报用法错误', async () => {
    const { err, log, error } = capture();

    const code = await project(['frobnicate'], { log, error, load: () => emptyConfig() });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('用法');
  });

  it('--help 输出用法退出 0', async () => {
    const { out, err, log, error } = capture();

    const code = await project(['--help'], { log, error, load: () => emptyConfig() });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out.join('\n')).toContain('deploy-cli project');
  });

  it('help 用法含 project 子命令', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await main(['help']);
    const output = spy.mock.calls.map((call) => String(call[0])).join('\n');
    spy.mockRestore();

    expect(code).toBe(0);
    expect(output).toContain('deploy-cli project');
  });

  it('--version 输出 package.json 版本号（M2-T2 #13）', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let output = '';
    let code = -1;
    try {
      code = await main(['--version']);
      output = spy.mock.calls.map((call) => String(call[0])).join('\n');
    } finally {
      spy.mockRestore();
    }
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf-8')) as { version: string };
    expect(code).toBe(0);
    expect(output.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(output.trim()).toBe(pkg.version);
  });

  it('help 用法含 --version 说明（#13）', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let output = '';
    try {
      await main(['help']);
      output = spy.mock.calls.map((call) => String(call[0])).join('\n');
    } finally {
      spy.mockRestore();
    }
    expect(output).toContain('--version');
    // R13 Minor 5：-V 别名必须入 USAGE
    expect(output).toContain('-V');
  });
});
