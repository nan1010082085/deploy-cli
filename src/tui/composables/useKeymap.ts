import { onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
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
 * 键名归一（R16 事件模型，面板/弹窗共用）：text 事件取 text、key 事件取 character ?? name。
 * 多字符文本（粘贴/连打）与 paste 不归一，防误触；命名键（enter/escape/up…）原样返回 name。
 */
export function keyName(event: TuiInputEvent): string | undefined {
  if (event.type === 'text') return event.text.length === 1 ? event.text : undefined;
  if (event.type === 'key') return event.key.character ?? event.key.name;
  return undefined;
}

/** 单字符键位（dispatchKey 用）：keyName 结果中只留单字符，命名键不入内 */
function keyChar(event: TuiInputEvent): string | undefined {
  const raw = keyName(event);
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

/** 模态挂载集（R17）：任一确认弹窗可见 = 全局键 1-6/q/? 停用（弹窗独占 y/n/enter/escape），防按 3 静默丢弃待确认动作 / 按 q 中途退出 */
const modalTokens = new Set<object>();
const modalOpen = ref(false);

/**
 * 模态登记（ConfirmModal 在 visible 时挂闸）：期间 useKeymap 全局分发暂停。
 * 按组件实例计数（token 随作用域释放），多弹窗/卸载不残留。
 */
export function useModalGate(visible: MaybeRefOrGetter<boolean>): void {
  const token = {};
  const sync = (open: boolean): void => {
    if (open) modalTokens.add(token);
    else modalTokens.delete(token);
    modalOpen.value = modalTokens.size > 0;
  };
  watch(() => toValue(visible), sync, { immediate: true });
  onScopeDispose(() => sync(false));
}

/** 键位路由接线：useInput 订阅 → dispatchKey → 回调；组件不碰输入流本体 */
export function useKeymap(handlers: KeymapHandlers): void {
  useInput((event) => {
    // R17：确认弹窗期间全局键一并停用，弹窗结论（y/n）出来前不得切面板/退出/开关帮助
    if (modalOpen.value) return;
    const action = dispatchKey(event);
    if (action === null) return;
    if (action.kind === 'panel') handlers.onPanel(action.panel);
    else if (action.kind === 'quit') handlers.onQuit();
    else handlers.onHelp();
  });
}
