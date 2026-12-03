import { accessSync, constants } from 'node:fs';
import { run, type Runner } from '../../core/exec';

export interface DoctorOptions {
  runner?: Runner;
  log?: (line: string) => void;
  canWrite?: (path: string) => boolean;
}

const SITES_AVAILABLE = '/etc/nginx/sites-available';
const MIN_NODE_MAJOR = 20;
/** 单项检查超时，防 docker/nginx 卡死挂死 doctor */
const PROBE_TIMEOUT_MS = 10_000;

interface ProbeResult {
  ok: boolean;
  detail: string;
}

async function probe(runner: Runner, cmd: string, args: string[]): Promise<ProbeResult> {
  try {
    const result = await runner(cmd, args, { timeoutMs: PROBE_TIMEOUT_MS });
    const output = result.code === 0 ? result.stdout || result.stderr : result.stderr || result.stdout;
    const detail = output.trim().split('\n')[0] ?? '';
    return { ok: result.code === 0, detail };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function defaultCanWrite(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 环境自检：返回退出码（存在失败项 1，否则 0；警告不影响退出码） */
export async function doctor(options: DoctorOptions = {}): Promise<number> {
  const runner = options.runner ?? run;
  const log = options.log ?? ((line: string) => console.log(line));
  const canWrite = options.canWrite ?? defaultCanWrite;

  let failed = false;
  const pass = (line: string) => log(`[✓] ${line}`);
  const fail = (line: string) => {
    failed = true;
    log(`[✗] ${line}`);
  };
  const warn = (line: string) => log(`[警告] ${line}`);

  log('deploy-cli doctor 环境自检');

  // Node.js >= 20
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (nodeMajor >= MIN_NODE_MAJOR) {
    pass(`Node.js v${process.versions.node}`);
  } else {
    fail(`Node.js v${process.versions.node} 过低，需要 >= ${MIN_NODE_MAJOR}`);
  }

  // docker：命令可用 + daemon 可连
  const dockerVersion = await probe(runner, 'docker', ['--version']);
  if (!dockerVersion.ok) {
    fail(`docker 不可用（docker --version 失败）: ${dockerVersion.detail}`);
  } else {
    pass(`docker 可用（${dockerVersion.detail}）`);
    const dockerInfo = await probe(runner, 'docker', ['info']);
    if (dockerInfo.ok) {
      pass('docker daemon 运行中');
    } else {
      fail(`docker daemon 未运行（docker info 失败）: ${dockerInfo.detail}`);
    }
  }

  // nginx
  const nginx = await probe(runner, 'nginx', ['-v']);
  if (nginx.ok) {
    pass(`nginx 可用（${nginx.detail}）`);
  } else {
    fail(`nginx 不可用（nginx -v 失败）: ${nginx.detail}`);
  }

  // 部署配置目录可写
  if (canWrite(SITES_AVAILABLE)) {
    pass(`${SITES_AVAILABLE} 可写`);
  } else {
    fail(`${SITES_AVAILABLE} 不可写`);
  }

  // 证书工具 acme.sh / certbot：缺→仅警告，不降退出码
  const acme = await probe(runner, 'acme.sh', ['--version']);
  const certbot = await probe(runner, 'certbot', ['--version']);
  const certTools = [acme.ok && 'acme.sh', certbot.ok && 'certbot'].filter(Boolean).join(' / ');
  if (certTools) {
    pass(`证书工具可用（${certTools}）`);
  } else {
    warn('未检测到 acme.sh / certbot，HTTPS 证书签发/续期不可用（仅警告，不影响退出码）');
  }

  return failed ? 1 : 0;
}
