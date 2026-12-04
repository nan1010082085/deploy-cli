import { loadConfig } from '../../core/config';
import { listProjects } from '../../core/project';
import { createNginx, type NginxApi, type NginxSiteSpec } from '../../core/nginx';
import { buildSpec } from '../../core/deploy';
import type { AppConfig } from '../../types';

export { buildSpec };

export interface NginxCliOptions {
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 注册表读取（默认 loadConfig） */
  load?: () => AppConfig;
  /** nginx 操作集（默认 createNginx()） */
  api?: NginxApi;
}

const USAGE = `用法: deploy-cli nginx <apply|remove|list> [参数]

子命令:
  apply <project> [--no-ssl]   按 deploy.yaml 的 nginx 配置写入站点 conf 并启用
  remove <project>            移除站点 conf 与软链
  list                        列出 deploy-cli 管理的站点

示例:
  deploy-cli nginx apply my-app
  deploy-cli nginx apply my-app --no-ssl
  deploy-cli nginx remove my-app
  deploy-cli nginx list`;

/** nginx 站点管理：apply / remove / list；返回退出码 */
export async function nginx(args: string[], options: NginxCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  const load = options.load ?? loadConfig;
  const api = options.api ?? createNginx();

  const [sub, ...rest] = args;
  if (sub === '-h' || sub === '--help') {
    log(USAGE);
    return 0;
  }
  if (sub === undefined) {
    error('缺少子命令');
    error(USAGE);
    return 1;
  }
  // F9：子命令级 -h/--help 识别（不得把 --help 当名字/slug）
  if (rest.includes('-h') || rest.includes('--help')) {
    log(USAGE);
    return 0;
  }

  try {
    switch (sub) {
      case 'apply': {
        const unknown = rest.filter((a) => a.startsWith('-') && a !== '--no-ssl');
        if (unknown.length > 0) {
          error(`未知参数: ${unknown.join(' ')}`);
          error(USAGE);
          return 1;
        }
        const positional = rest.filter((a) => !a.startsWith('-'));
        const name = positional[0];
        if (name === undefined || positional.length > 1) {
          error('apply 需要且仅需要一个 <project> 参数');
          error(USAGE);
          return 1;
        }
        const noSsl = rest.includes('--no-ssl');
        const row = listProjects(load()).find((r) => r.name === name);
        if (!row) {
          error(`未找到项目: ${name}（先 deploy-cli project add 注册）`);
          return 1;
        }
        if (!row.config) {
          error(`项目配置不可用: ${name}: ${row.error ?? ''}`);
          return 1;
        }
        const spec = buildSpec(row.config, noSsl);
        await api.applySite(spec);
        log(`已应用站点: ${spec.slug}（deploy-cli-${spec.slug}.conf，server_name ${spec.serverName}，ssl ${spec.ssl}）`);
        return 0;
      }
      case 'remove': {
        // M2-T2 #6：拒绝 - 开头参数（不得把参数当 slug 传进 removeSite）
        const dash = rest.filter((a) => a.startsWith('-'));
        if (dash.length > 0) {
          error(`未知参数: ${dash.join(' ')}`);
          error(USAGE);
          return 1;
        }
        const name = rest[0];
        if (name === undefined || rest.length > 1) {
          error('remove 需要且仅需要一个 <project> 参数');
          error(USAGE);
          return 1;
        }
        await api.removeSite(name);
        log(`已移除站点配置: deploy-cli-${name}.conf`);
        return 0;
      }
      case 'list': {
        if (rest.length > 0) {
          error(`未知参数: ${rest.join(' ')}`);
          error(USAGE);
          return 1;
        }
        const sites = await api.listSites();
        log('SLUG');
        for (const slug of sites) log(slug);
        return 0;
      }
      default:
        error(`未知子命令: ${sub}`);
        error(USAGE);
        return 1;
    }
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
