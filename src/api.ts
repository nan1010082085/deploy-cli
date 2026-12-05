/**
 * 编程接口（M2-T3）：供外部脚本（node -e、自动化）调用的核心 API——创建向导之外的程序化入口。
 * 仅再导出既有 core 面，零新逻辑；createManagedProject 不经 CLI 暴露（向导/API 专用）。
 */
export {
  ProjectConfigError,
  loadProject,
  saveProject,
  listProjects,
  addProject,
  removeProject,
  generateCompose,
  hasComposeMarker,
  COMPOSE_MARKER,
  managedRoot,
  managedDir,
  createManagedProject,
  type RegisteredProject,
} from './core/project';
export { PROJECT_LABEL, COMPOSE_SERVICE_LABEL } from './core/types';
export type { DeployYaml, ProjectType } from './core/types';
// M3 递延 #7：配置读写一并导出（API 面自洽——注册/注销项目需与 loadConfig/saveConfig 同入口使用）
export { loadConfig, saveConfig } from './core/config';
