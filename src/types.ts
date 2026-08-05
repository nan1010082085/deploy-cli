/** 服务器配置 */
export interface ServerConfig {
  name: string;
  host: string;
  port: number;
  username: string;
  privateKey?: string; // 路径，支持 ~ 展开
  password?: string;
}

/** 隧道配置 */
export interface TunnelConfig {
  name: string;
  server: string; // 引用 ServerConfig.name
  localPort: number;
  remoteHost: string;
  remotePort: number;
  autoStart: boolean;
}

/** 项目配置 */
export interface ProjectConfig {
  name: string;
  path: string; // 本地项目路径
  deployDir: string; // 部署脚本目录，通常 "deploy"
  server?: string; // 默认服务器（信息展示用）
}

/** 运行时隧道状态 */
export interface TunnelState {
  name: string;
  server: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  autoStart: boolean;
  status: 'running' | 'stopped' | 'error';
  message?: string;
}

/** 部署脚本 */
export interface DeployScript {
  project: string;
  name: string; // 文件名，如 deploy.sh
  path: string; // 完整路径
  lastRun?: string; // ISO 时间
  lastResult?: 'success' | 'fail';
}

/** 日志条目 */
export interface LogEntry {
  time: string; // HH:mm:ss
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

/** 应用配置文件 */
export interface AppConfig {
  servers: ServerConfig[];
  tunnels: TunnelConfig[];
  projects: ProjectConfig[];
}
