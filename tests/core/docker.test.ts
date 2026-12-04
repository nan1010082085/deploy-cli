import { describe, it, expect } from 'vitest';
import { createDocker, logsArgs, execFailureMessage, DOCKER_TIMEOUT_MS } from '../../src/core/docker';
import { execFailureMessage as coreExecFailureMessage } from '../../src/core/exec';
import type { ExecOptions, ExecResult, Runner } from '../../src/core/exec';

interface Call {
  cmd: string;
  args: string[];
  opts?: ExecOptions;
}

/** fake Runner：记录调用并返回罐头输出 */
function fakeRunner(
  responder: (cmd: string, args: string[], opts?: ExecOptions) => ExecResult = () => ({ code: 0, stdout: '', stderr: '' }),
) {
  const calls: Call[] = [];
  const runner: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return responder(cmd, args, opts);
  };
  return { runner, calls };
}

describe('core/docker', () => {
  it('listContainers 解析 docker ps json 行', async () => {
    const stdout = [
      '{"Id":"a1","Names":"n1","Image":"img","State":"running","Status":"Up 2 hours","Ports":"0.0.0.0:80->80/tcp"}',
      '{"Id":"a2","Names":"n2","Image":"img2","State":"exited","Status":"Exited (0) 5 minutes ago","Ports":""}',
    ].join('\n');
    const { runner, calls } = fakeRunner(() => ({ code: 0, stdout: stdout + '\n', stderr: '' }));
    const docker = createDocker(runner);

    const containers = await docker.listContainers();

    expect(containers).toHaveLength(2);
    expect(containers[0]).toEqual({
      id: 'a1',
      name: 'n1',
      image: 'img',
      state: 'running',
      status: 'Up 2 hours',
      ports: '0.0.0.0:80->80/tcp',
    });
    expect(containers[1]).toEqual({
      id: 'a2',
      name: 'n2',
      image: 'img2',
      state: 'exited',
      status: 'Exited (0) 5 minutes ago',
      ports: '',
    });
    expect(calls[0].cmd).toBe('docker');
    expect(calls[0].args).toEqual(['ps', '--format', '{{json .}}']);
  });

  it('listContainers 兼容真实 docker ps 的 ID 大写键', async () => {
    const stdout = '{"ID":"a3","Names":"n3","Image":"img","State":"running","Status":"Up 1 minute","Ports":""}';
    const { runner } = fakeRunner(() => ({ code: 0, stdout: stdout + '\n', stderr: '' }));
    const docker = createDocker(runner);

    const containers = await docker.listContainers();

    expect(containers[0]?.id).toBe('a3');
  });

  it('all/name 参数透传', async () => {
    const { runner, calls } = fakeRunner();
    const docker = createDocker(runner);

    await docker.listContainers({ all: true, name: 'x' });

    expect(calls[0].args).toContain('-a');
    expect(calls[0].args).toContain('--filter');
    expect(calls[0].args).toContain('name=x');
  });

  it('listContainers 失败时抛错含命令原文与 stderr 摘要', async () => {
    const { runner } = fakeRunner(() => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }));
    const docker = createDocker(runner);

    await expect(docker.listContainers()).rejects.toThrow(/docker ps .*--format/);
    await expect(docker.listContainers()).rejects.toThrow(/Cannot connect to the Docker daemon/);
  });

  it('logs tail/follow 透传且 onLine 流式', async () => {
    const { runner, calls } = fakeRunner((_cmd, _args, opts) => {
      opts?.onLine?.('line-1', 'stdout');
      opts?.onLine?.('line-2', 'stderr');
      return { code: 0, stdout: 'line-1\nline-2\n', stderr: '' };
    });
    const docker = createDocker(runner);
    const lines: string[] = [];

    const result = await docker.logs('web', { tail: 5, follow: true, onLine: (line) => lines.push(line) });

    expect(result.code).toBe(0);
    expect(calls[0].args).toEqual(['logs', '--tail', '5', '--follow', 'web']);
    expect(lines).toEqual(['line-1', 'line-2']);
  });

  it('composeUp 带 -f 与可选 --build，cwd 为项目目录', async () => {
    const { runner, calls } = fakeRunner();
    const docker = createDocker(runner);

    await docker.composeUp('/srv/proj', 'docker-compose.yml', { build: true });
    expect(calls[0].args).toEqual(['compose', '-f', 'docker-compose.yml', 'up', '-d', '--build']);
    expect(calls[0].opts?.cwd).toBe('/srv/proj');

    await docker.composeUp('/srv/proj', 'docker-compose.yml');
    expect(calls[1].args).toEqual(['compose', '-f', 'docker-compose.yml', 'up', '-d']);
    expect(calls[1].args).not.toContain('--build');
    expect(calls[1].opts?.cwd).toBe('/srv/proj');
  });

  it('composeDown/composeBuild/restart/stop/remove 参数透传', async () => {
    const { runner, calls } = fakeRunner();
    const docker = createDocker(runner);

    await docker.composeDown('/srv/proj', 'docker-compose.yml');
    await docker.composeBuild('/srv/proj', 'docker-compose.yml');
    await docker.restart('web');
    await docker.stop('web');
    await docker.remove('web', { force: true });
    await docker.remove('web2');

    expect(calls[0].args).toEqual(['compose', '-f', 'docker-compose.yml', 'down']);
    expect(calls[0].opts?.cwd).toBe('/srv/proj');
    expect(calls[1].args).toEqual(['compose', '-f', 'docker-compose.yml', 'build']);
    expect(calls[2].args).toEqual(['restart', 'web']);
    expect(calls[3].args).toEqual(['stop', 'web']);
    expect(calls[4].args).toEqual(['rm', '--force', 'web']);
    expect(calls[5].args).toEqual(['rm', 'web2']);
  });

  it('logsArgs/execFailureMessage 构造命令原文与 stderr 摘要', () => {
    expect(logsArgs('web', { tail: 5, follow: true })).toEqual(['logs', '--tail', '5', '--follow', 'web']);
    expect(logsArgs('web')).toEqual(['logs', 'web']);
    const message = execFailureMessage('docker', ['logs', 'web'], {
      code: 1,
      stdout: '',
      stderr: 'Error: no such container: web\n更多细节\n',
    });
    expect(message).toContain('docker logs web');
    expect(message).toContain('exit 1');
    expect(message).toContain('no such container: web');
  });

  it('execFailureMessage 摘要优先错误行：docker compose 进度行不挤掉真错误（M1-T5 评审修复）', () => {
    const message = execFailureMessage('docker', ['compose', '-f', 'docker-compose.yml', 'up', '-d'], {
      code: 1,
      stdout: '',
      stderr: [
        'Network deploy-cli-test-proj_default Creating',
        'Network deploy-cli-test-proj_default Created',
        'Container deploy-cli-test-proj-deploy-cli-test-1 Creating',
        'Container deploy-cli-test-proj-deploy-cli-test-1 Created',
        'Container deploy-cli-test-proj-deploy-cli-test-1 Starting',
        'Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint x: failed to bind host port 127.0.0.1:18080/tcp: address already in use',
      ].join('\n'),
    });
    expect(message).toContain('docker compose -f docker-compose.yml up -d');
    expect(message).toContain('exit 1');
    expect(message).toContain('failed to bind host port 127.0.0.1:18080/tcp');
  });

  it('execFailureMessage 摘要无错误行时取 stderr 尾部', () => {
    const message = execFailureMessage('git', ['-C', '/x', 'pull'], {
      code: 1,
      stdout: '',
      stderr: 'line-a\nline-b\nline-c\nline-d\nline-e\n',
    });
    expect(message).toContain('line-c line-d line-e');
    expect(message).not.toContain('line-a');
  });

  it('execFailureMessage 与 core/exec 同一实现（M2-T2 #2 壳统一）', () => {
    expect(execFailureMessage).toBe(coreExecFailureMessage);
  });

  it('onLine 透传 stream 标签：stderr 行可路由 error sink（M2-T2 #3）', async () => {
    const { runner } = fakeRunner((_cmd, _args, opts) => {
      opts?.onLine?.('out-line', 'stdout');
      opts?.onLine?.('err-line', 'stderr');
      return { code: 0, stdout: '', stderr: '' };
    });
    const docker = createDocker(runner);
    const got: Array<[string, string | undefined]> = [];

    await docker.logs('web', { onLine: (line, stream) => got.push([line, stream]) });

    expect(got).toEqual([
      ['out-line', 'stdout'],
      ['err-line', 'stderr'],
    ]);
  });

  it('docker 调用默认挂 600s 超时，--follow 除外（F5）', async () => {
    const { runner, calls } = fakeRunner();
    const docker = createDocker(runner);

    await docker.listContainers();
    await docker.composeUp('/srv/p', 'docker-compose.yml');
    await docker.restart('web');
    await docker.logs('web', { tail: 5 });
    await docker.logs('web', { follow: true });

    expect(DOCKER_TIMEOUT_MS).toBe(600_000);
    expect(calls[0].opts?.timeoutMs).toBe(600_000);
    expect(calls[1].opts?.timeoutMs).toBe(600_000);
    expect(calls[2].opts?.timeoutMs).toBe(600_000);
    expect(calls[3].opts?.timeoutMs).toBe(600_000);
    // --follow 流式长连不挂超时（F5 明文豁免）
    expect(calls[4].opts?.timeoutMs).toBeUndefined();
  });
});

describe('core/docker 容器 labels 解析（M2-T3 归属 label 化）', () => {
  it('listContainers 解析 Labels 串（docker ps 逗号分隔 k=v）→ labels 表；缺失 → undefined', async () => {
    const stdout = [
      '{"Id":"a1","Names":"n1","Image":"img","State":"running","Status":"Up 1 minute","Ports":"","Labels":"deploy-cli.project=my-app,com.docker.compose.service=web,com.docker.compose.project=my-app"}',
      '{"Id":"a2","Names":"n2","Image":"img","State":"running","Status":"Up 1 minute","Ports":"","Labels":""}',
      '{"Id":"a3","Names":"n3","Image":"img","State":"running","Status":"Up 1 minute","Ports":""}',
    ].join('\n');
    const { runner } = fakeRunner(() => ({ code: 0, stdout: stdout + '\n', stderr: '' }));
    const docker = createDocker(runner);

    const containers = await docker.listContainers();

    expect(containers[0]?.labels).toEqual({
      'deploy-cli.project': 'my-app',
      'com.docker.compose.service': 'web',
      'com.docker.compose.project': 'my-app',
    });
    expect(containers[1]?.labels).toBeUndefined();
    expect(containers[2]?.labels).toBeUndefined();
  });

  it('Labels 值含 = 时按首个 = 切键值；个别 docker 版本输出对象形态也可解析', async () => {
    const stdout = [
      '{"Id":"a1","Names":"n1","Image":"img","State":"running","Status":"Up","Ports":"","Labels":"deploy-cli.project=a=b"}',
      '{"Id":"a2","Names":"n2","Image":"img","State":"running","Status":"Up","Ports":"","Labels":{"deploy-cli.project":"obj"}}',
    ].join('\n');
    const { runner } = fakeRunner(() => ({ code: 0, stdout: stdout + '\n', stderr: '' }));
    const docker = createDocker(runner);

    const containers = await docker.listContainers();

    expect(containers[0]?.labels).toEqual({ 'deploy-cli.project': 'a=b' });
    expect(containers[1]?.labels).toEqual({ 'deploy-cli.project': 'obj' });
  });
});
