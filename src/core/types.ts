/** 项目部署类型 */
export type ProjectType = 'compose' | 'image' | 'static';

/** 容器归属 label 键（M2-T3）：generateCompose 写入 compose 服务级 labels，归属判定优先匹配，无 label 回退精确名后过滤 */
export const PROJECT_LABEL = 'deploy-cli.project';

/** compose 自动标注的服务名 label（R14/F10）：deploy.yaml `services` 过滤口径，缺省/空=全部 */
export const COMPOSE_SERVICE_LABEL = 'com.docker.compose.service';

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
