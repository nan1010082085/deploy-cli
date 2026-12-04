import { existsSync, lstatSync, readdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, ExecError, type ExecResult, type Runner } from './exec';

export interface NginxSiteSpec {
  slug: string;                    // 必须 /^[a-z0-9-]+$/（不含路径字符）
  serverName: string;
  root?: string;                   // static 型
  upstream?: string;               // 代理型，如 127.0.0.1:3000
  ssl: 'none' | 'acme' | 'custom';
  certPath?: string; keyPath?: string;   // ssl==='custom' 必填
}

export interface NginxApi {
  applySite(spec: NginxSiteSpec): Promise<void>
  removeSite(slug: string): Promise<void>
  listSites(): Promise<string[]>
  requestCert(domain: string): Promise<{ tool: 'acme.sh' | 'certbot'; certPath: string; keyPath: string }>
}

/** conf 命名空间前缀：文件名恒为 deploy-cli-<slug>.conf，前缀由模块拼接，调用方无法绕过 */
const CONF_PREFIX = 'deploy-cli-';
const CONF_SUFFIX = '.conf';
const SLUG_RE = /^[a-z0-9-]+$/;
/** 渲染进 conf 的字段形状校验（防 conf 注入）：域名 / 绝对路径 / host:port，统一排除 conf 元字符与空白 */
const DOMAIN_RE = /^(\*\.)?[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const ABS_PATH_RE = /^\/[A-Za-z0-9._/-]*$/;
const UPSTREAM_RE = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):([0-9]{1,5})$/;
const DEFAULT_SITES_AVAILABLE = '/etc/nginx/sites-available';
const DEFAULT_SITES_ENABLED = '/etc/nginx/sites-enabled';
const DEFAULT_CONF_D = '/etc/nginx/conf.d';
/** acme.sh 用户级安装目录（R6 约定），requestCert 返回其下证书路径 */
const ACME_HOME = '/root/.acme.sh';
/** acme.sh --issue 在证书未到期时的跳过退出码（RENEW_SKIP），视同成功 */
const ACME_RENEW_SKIP = 2;

/** lstat 判断存在性：坏软链（existsSync 为 false）也算存在，避免 EEXIST */
function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** slug 合法性（防路径穿越与共享 conf 误伤），任何写/删操作前最先校验 */
function validateSlug(slug: string): void {
  if (!SLUG_RE.test(slug)) {
    throw new Error(`非法 slug: ${JSON.stringify(slug)}，仅允许小写字母、数字与连字符（禁止路径字符与大写）`);
  }
}

function validateSpec(spec: NginxSiteSpec): void {
  validateSlug(spec.slug);
  if (!spec.serverName?.trim()) {
    throw new Error('NginxSiteSpec 缺少 serverName');
  }
  // 渲染进 conf 的字段必须过形状校验：`#`/`;`/`{}`/引号/换行/空白等 conf 元字符可静默改写 server 配置
  if (!DOMAIN_RE.test(spec.serverName)) {
    throw new Error(
      `NginxSiteSpec.serverName 非法: ${JSON.stringify(spec.serverName)}，仅允许域名字符（字母数字.-，可选 *. 前缀；禁止 conf 元字符与空白）`,
    );
  }
  const hasRoot = spec.root !== undefined && spec.root !== '';
  const hasUpstream = spec.upstream !== undefined && spec.upstream !== '';
  if (hasRoot === hasUpstream) {
    throw new Error('NginxSiteSpec 需要且仅需要 root（static 型）或 upstream（代理型）之一');
  }
  if (spec.root !== undefined && spec.root !== '') {
    validateAbsPath('root', spec.root);
  }
  if (spec.upstream !== undefined && spec.upstream !== '') {
    const match = spec.upstream.match(UPSTREAM_RE);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) {
      throw new Error(
        `NginxSiteSpec.upstream 非法: ${JSON.stringify(spec.upstream)}，须为 host:port（端口 1-65535；禁止 conf 元字符与空白）`,
      );
    }
  }
  if (spec.ssl === 'custom' && (!spec.certPath || !spec.keyPath)) {
    throw new Error('ssl:custom 需要 certPath 与 keyPath');
  }
  if (spec.certPath) validateAbsPath('certPath', spec.certPath);
  if (spec.keyPath) validateAbsPath('keyPath', spec.keyPath);
}

function validateAbsPath(field: string, value: string): void {
  if (!ABS_PATH_RE.test(value)) {
    throw new Error(
      `NginxSiteSpec.${field} 非法: ${JSON.stringify(value)}，须为绝对路径且不含 conf 元字符与空白`,
    );
  }
}

/** 失败信息：命令原文 + exit 码 + stderr 摘要（包裹为 ExecError，附完整结果） */
function execFailure(cmd: string, args: string[], result: ExecResult, note?: string): ExecError {
  const summary = result.stderr
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(0, 3)
    .join(' ');
  const message = `${note ? `${note}: ` : ''}命令失败: ${[cmd, ...args].join(' ')}（exit ${result.code}）${
    summary ? `: ${summary}` : '（stderr 无输出）'
  }`;
  return new ExecError(message, result);
}

/**
 * 路径探测：sites-available 与 sites-enabled 同时存在 → sites 模式（软链）；否则 conf.d 模式（无软链）。
 * 仅凭 sites-available 存在不足以走 sites 模式：无 sites-enabled 时（nginx.conf 直接 include sites-available/*）
 * 软链无处落地，且 .bak/.new 会被 `include ...*` 通配吸入，破坏回滚与删除的生效性。
 */
export function resolveNginxPaths(exists: (path: string) => boolean = existsSync): {
  sitesAvailable: string;
  sitesEnabled?: string;
} {
  if (exists(DEFAULT_SITES_AVAILABLE) && exists(DEFAULT_SITES_ENABLED)) {
    return { sitesAvailable: DEFAULT_SITES_AVAILABLE, sitesEnabled: DEFAULT_SITES_ENABLED };
  }
  return { sitesAvailable: DEFAULT_CONF_D };
}

/** 渲染 server 块；withSsl 时要求 certPath/keyPath（acme 需先 requestCert 取得） */
function renderBlock(spec: NginxSiteSpec, withSsl: boolean): string {
  validateSpec(spec);
  if (withSsl && (!spec.certPath || !spec.keyPath)) {
    throw new Error(`ssl:${spec.ssl} 需要 certPath 与 keyPath（acme 需先 requestCert 取得）`);
  }
  const lines: string[] = [];
  lines.push(`# ${CONF_PREFIX}${spec.slug}${CONF_SUFFIX} — 由 deploy-cli 管理，请勿手动修改`);
  lines.push('server {');
  lines.push('    listen 80;');
  if (withSsl) {
    lines.push('    listen 443 ssl;');
  }
  lines.push(`    server_name ${spec.serverName};`);
  lines.push('');
  if (withSsl) {
    lines.push(`    ssl_certificate ${spec.certPath};`);
    lines.push(`    ssl_certificate_key ${spec.keyPath};`);
    lines.push('');
  }
  if (spec.root) {
    lines.push(`    root ${spec.root};`);
    lines.push('');
    lines.push('    location / {');
    lines.push('        try_files $uri $uri/ =404;');
    lines.push('    }');
  } else {
    lines.push('    location / {');
    lines.push(`        proxy_pass http://${spec.upstream};`);
    lines.push('        proxy_set_header Host $host;');
    lines.push('        proxy_set_header X-Real-IP $remote_addr;');
    lines.push('        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;');
    lines.push('        proxy_set_header X-Forwarded-Proto $scheme;');
    lines.push('    }');
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

export function renderServerBlock(spec: NginxSiteSpec): string {
  return renderBlock(spec, spec.ssl !== 'none');
}

export function createNginx(runner: Runner = run, paths?: { sitesAvailable: string; sitesEnabled?: string }): NginxApi {
  // 显式 paths 优先；缺省按 resolveNginxPaths 探测（sites 模式 ↔ conf.d 模式）
  const resolved = paths ?? resolveNginxPaths();
  const sitesAvailable = resolved.sitesAvailable;
  const sitesEnabled = resolved.sitesEnabled;

  const confName = (slug: string): string => `${CONF_PREFIX}${slug}${CONF_SUFFIX}`;
  // 临时/备份文件加隐藏前缀（R7 硬要求）：nginx include 用 glob(3)（无 GLOB_PERIOD），dotfile 不被任何通配吸入——
  // 同时避开 `*.conf`（后缀不匹配）与裸 `*`（dotfile 不匹配）两类 include（本机 conf.d=*.conf、sites-available=裸 *）
  const tmpName = (slug: string): string => `.${confName(slug)}.new`;
  const bakName = (slug: string): string => `.${confName(slug)}.bak`;

  /**
   * 写盘/回滚流程：新内容写隐藏 .conf.new → 旧 conf 备份隐藏 .bak → .new 原子改名 → 建 sites-enabled 软链 → nginx -t；
   * 失败：恢复 .bak（或删新文件）、移除本次新建的软链、抛 ExecError；成功：nginx -s reload、清 .bak。
   */
  async function writeSite(slug: string, content: string): Promise<void> {
    const conf = join(sitesAvailable, confName(slug));
    const tmp = join(sitesAvailable, tmpName(slug));
    const bak = join(sitesAvailable, bakName(slug));
    writeFileSync(tmp, content, 'utf-8');
    const existed = pathExists(conf);
    if (existed) renameSync(conf, bak);
    renameSync(tmp, conf);
    const link = sitesEnabled ? join(sitesEnabled, confName(slug)) : undefined;
    // 仅移除本次新建的软链；既有站点的软链属于原配置，回滚时不得触碰
    const linkCreated = link ? !pathExists(link) : false;
    if (link && linkCreated) symlinkSync(conf, link);

    // R2：nginx -t 无论 code!==0 还是 Runner reject（spawn 失败/超时）都必须走同一回滚，再抛错
    const rollback = (): void => {
      if (existed) renameSync(bak, conf);
      else unlinkSync(conf);
      if (link && linkCreated) unlinkSync(link);
    };

    let test: ExecResult;
    try {
      test = await runner('nginx', ['-t']);
    } catch (error) {
      rollback();
      throw error;
    }
    if (test.code !== 0) {
      rollback();
      throw execFailure('nginx', ['-t'], test, `nginx -t 校验失败，已回滚站点配置 ${conf}`);
    }
    let reload: ExecResult;
    try {
      reload = await runner('nginx', ['-s', 'reload']);
    } catch (error) {
      // 与 code!==0 同等处置：reload 失败不回滚，保留 .bak 供人工恢复，原样抛出（run 的 ExecError 已含命令原文）
      throw error;
    }
    if (reload.code !== 0) {
      throw execFailure('nginx', ['-s', 'reload'], reload, `nginx reload 失败，保留备份 ${bak} 供人工恢复`);
    }
    if (existed) unlinkSync(bak);
  }

  async function requestCert(domain: string): Promise<{ tool: 'acme.sh' | 'certbot'; certPath: string; keyPath: string }> {
    const acmeBin = `${ACME_HOME}/acme.sh`;
    const hasAcme = (await runner('sh', ['-c', `test -x ${acmeBin}`])).code === 0;
    if (hasAcme) {
      const args = ['--issue', '--nginx', '-d', domain];
      const result = await runner(acmeBin, args);
      if (result.code !== 0 && result.code !== ACME_RENEW_SKIP) {
        throw execFailure(acmeBin, args, result, `acme.sh 签发失败: ${domain}`);
      }
      return {
        tool: 'acme.sh',
        certPath: `${ACME_HOME}/${domain}/fullchain.cer`,
        keyPath: `${ACME_HOME}/${domain}/${domain}.key`,
      };
    }
    const hasCertbot = (await runner('sh', ['-c', 'command -v certbot'])).code === 0;
    if (hasCertbot) {
      const args = ['--nginx', '-d', domain, '--non-interactive', '--agree-tos', '--register-unsafely-without-email'];
      const result = await runner('certbot', args);
      if (result.code !== 0) {
        throw execFailure('certbot', args, result, `certbot 签发失败: ${domain}`);
      }
      return {
        tool: 'certbot',
        certPath: `/etc/letsencrypt/live/${domain}/fullchain.pem`,
        keyPath: `/etc/letsencrypt/live/${domain}/privkey.pem`,
      };
    }
    throw new Error(`未找到 acme.sh 或 certbot，无法签发证书（${domain}）。请先安装其一（acme.sh: curl https://get.acme.sh | sh）`);
  }

  return {
    async applySite(spec) {
      validateSpec(spec);
      if (spec.ssl === 'acme') {
        // 先上线 HTTP 块：acme.sh/certbot 的 --nginx 模式要求已存在匹配 server_name 的站点配置
        await writeSite(spec.slug, renderBlock(spec, false));
        const cert = await requestCert(spec.serverName);
        await writeSite(spec.slug, renderBlock({ ...spec, certPath: cert.certPath, keyPath: cert.keyPath }, true));
        return;
      }
      await writeSite(spec.slug, renderBlock(spec, spec.ssl !== 'none'));
    },

    async removeSite(slug) {
      validateSlug(slug);
      const conf = join(sitesAvailable, confName(slug));
      if (!pathExists(conf)) {
        throw new Error(`未找到站点配置: ${conf}`);
      }
      const bak = join(sitesAvailable, bakName(slug));
      const link = sitesEnabled ? join(sitesEnabled, confName(slug)) : undefined;
      const hadLink = link ? pathExists(link) : false;
      // 与 applySite 同等回滚对等（R2）：删除同样可能使全局 nginx -t 失败，须能整体恢复
      renameSync(conf, bak);
      if (link && hadLink) unlinkSync(link);

      const rollback = (): void => {
        renameSync(bak, conf);
        if (link && hadLink) symlinkSync(conf, link);
      };

      let test: ExecResult;
      try {
        test = await runner('nginx', ['-t']);
      } catch (error) {
        // R2：Runner reject 通道同样回滚（conf 与软链整体恢复），再抛出原错误
        rollback();
        throw error;
      }
      if (test.code !== 0) {
        rollback();
        throw execFailure('nginx', ['-t'], test, `nginx -t 校验失败，已回滚删除操作 ${conf}`);
      }
      let reload: ExecResult;
      try {
        reload = await runner('nginx', ['-s', 'reload']);
      } catch (error) {
        // 与 code!==0 同等处置：保留 .bak 供人工恢复，原样抛出
        throw error;
      }
      if (reload.code !== 0) {
        throw execFailure('nginx', ['-s', 'reload'], reload, `nginx reload 失败，保留备份 ${bak} 供人工恢复`);
      }
      unlinkSync(bak);
    },

    async listSites() {
      return readdirSync(sitesAvailable)
        .filter((name) => name.startsWith(CONF_PREFIX) && name.endsWith(CONF_SUFFIX))
        .map((name) => name.slice(CONF_PREFIX.length, -CONF_SUFFIX.length))
        .filter((slug) => SLUG_RE.test(slug))
        .sort();
    },

    requestCert,
  };
}
