import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import type { ExecOptions, Runner } from '../../src/core/exec';
import type { DeployYaml } from '../../src/core/types';

/** 记录 runDeploy 内部 createNginx 注入的 runner（A3：断言 nginx 档 timeoutMs=120000） */
const captured = vi.hoisted(() => ({ runners: [] as unknown[] }));

vi.mock('../../src/core/nginx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/nginx')>();
  return {
    ...actual,
    createNginx: (runner?: Runner) => {
      if (runner) captured.runners.push(runner);
      return {
        async applySite() {},
        async removeSite() {},
        async listSites() {
          return [];
        },
        async requestCert(domain: string) {
          return {
            tool: 'acme.sh' as const,
            certPath: `/root/.acme.sh/${domain}/fullchain.cer`,
            keyPath: `/root/.acme.sh/${domain}/${domain}.key`,
          };
        },
      };
    },
  };
});

import { runDeploy } from '../../src/core/deploy';

describe('core/deploy 步骤超时档位（A3 补测：nginx 120s / 其余 600s）', () => {
  it('createNginx 注入的 runner 挂 120s 超时，流水线钩子等 600s', async () => {
    const calls: { cmd: string; args: string[]; opts?: ExecOptions }[] = [];
    const runner: Runner = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { code: 0, stdout: '', stderr: '' };
    };
    const cwd = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-'));
    const project: DeployYaml = {
      name: 'deploy-cli-test',
      type: 'static',
      root: '/var/www/deploy-cli-test',
      nginx: { domain: 'deploy-cli-test.pyflow.icu', ssl: 'none' },
      deploy: { update: 'none', pre: ['echo hi'] },
    };

    const result = await runDeploy(project, { cwd, onEvent: () => {}, runner });

    expect(result).toEqual({ ok: true });
    // 流水线钩子档 600s
    const preCall = calls.find((c) => c.cmd === 'bash');
    expect(preCall?.opts?.timeoutMs).toBe(600_000);
    // nginx 档 120s：断言 runDeploy 注入 createNginx 的 runner（SHORT 档）
    const nginxRunner = captured.runners.at(-1) as Runner | undefined;
    expect(nginxRunner).toBeDefined();
    await nginxRunner!('nginx', ['-t']);
    const nginxCall = calls.find((c) => c.cmd === 'nginx');
    expect(nginxCall?.opts?.timeoutMs).toBe(120_000);
  });
});
