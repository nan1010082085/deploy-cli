/** 项目部署类型 */
export type ProjectType = 'compose' | 'image' | 'static';

/** 项目 deploy.yaml 模型 */
export interface DeployYaml {
  name: string; type: ProjectType;
  composeFile?: string; services?: string[];        // compose 型（composeFile 缺省 'docker-compose.yml'）
  image?: string; ports?: string[]; volumes?: string[]; env?: Record<string, string>;  // image 型
  root?: string;                                     // static 型
  nginx?: { domain: string; upstream?: string; ssl: 'none' | 'acme' | 'custom' };
  deploy?: { update?: 'git-pull' | 'none'; build?: string; pre?: string[]; post?: string[] };
  healthUrl?: string;
}
