import { useInput, type TuiInputEvent } from '@vue-tui/runtime';

/** 六面板（spec 6.4）：键位 1-6 与数组序一一对应 */
export const PANEL_IDS = ['projects', 'containers', 'deploy', 'status', 'tunnels', 'output'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/** 面板标题（骨架/状态栏共用；中文文案） */
export const PANEL_TITLES: Record<PanelId, string> = {
  projects: 'Projects 项目',
  containers: 'Containers 容器',
  deploy: 'Deploy 部署',
  status: 'Status 状态',
  tunnels: 'Tunnels 隧道',
  output: 'Output 输出',
};

/** 键位路由动作：切面板 / 退出 / 帮助开关 */
export type KeyAction = { kind: 'panel'; panel: PanelId } | { kind: 'quit' } | { kind: 'help' };

/**
 * 提取单字符键位：text 事件取 text、key 事件取 character/name（同一输入事实只出一个公共事件，不会双发）。
 * 多字符文本（粘贴/连打）不分发，防误触退出。
 */
function keyChar(event: TuiInputEvent): string | undefined {
  let raw: string | undefined;
  if (event.type === 'text') raw = event.text;
  else if (event.type === 'key') raw = event.key.character ?? event.key.name;
  return raw !== undefined && raw.length === 1 ? raw : undefined;
}

/** 键位分发（纯函数，单测锚点）：1-6 切面板、q 退出、? 帮助；其余不分发 */
export function dispatchKey(event: TuiInputEvent): KeyAction | null {
  const ch = keyChar(event);
  if (ch === undefined) return null;
  if (ch >= '1' && ch <= '6') return { kind: 'panel', panel: PANEL_IDS[Number(ch) - 1]! };
  if (ch === 'q') return { kind: 'quit' };
  if (ch === '?') return { kind: 'help' };
  return null;
}

export interface KeymapHandlers {
  onPanel: (panel: PanelId) => void;
  onQuit: () => void;
  onHelp: () => void;
}

/** 键位路由接线：useInput 订阅 → dispatchKey → 回调；组件不碰输入流本体 */
export function useKeymap(handlers: KeymapHandlers): void {
  useInput((event) => {
    const action = dispatchKey(event);
    if (action === null) return;
    if (action.kind === 'panel') handlers.onPanel(action.panel);
    else if (action.kind === 'quit') handlers.onQuit();
    else handlers.onHelp();
  });
}
