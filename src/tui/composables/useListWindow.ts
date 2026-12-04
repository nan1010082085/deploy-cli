import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';

/**
 * 列表滚动视口（M2-T8 评审修复 R23）：长列表截断渲染 + 窗口随选中移动。
 * 根因：面板行数超过小视口（80x24 约 14 行）时，无界 v-for 既把行挤出可视区（j/k 选中漂出屏幕），
 * 又把行内末位 ConfirmModal 挤压至内容空白。窗口化后行数恒 ≤ capacity，选中恒可见（弹窗另走绝对定位出列）。
 */
export const LIST_VIEWPORT_ROWS = 12;

/** 列表窗口（纯函数，单测锚点）：恒含 sel；超容量时窗口以 sel 为中心并收敛到边界；sel 越界按边界收敛（行刷新收缩防漂出） */
export function listWindow(
  total: number,
  sel: number,
  capacity: number = LIST_VIEWPORT_ROWS,
): { start: number; end: number } {
  if (total <= capacity) return { start: 0, end: total };
  const safeSel = Math.min(Math.max(0, sel), total - 1);
  const start = Math.min(Math.max(0, safeSel - Math.floor(capacity / 2)), total - capacity);
  return { start, end: start + capacity };
}

export interface ListWindow<T> {
  /** 当前窗口（start 为窗口首行的绝对下标） */
  readonly win: ComputedRef<{ start: number; end: number }>;
  /** 窗口内行（v-for 消费；行模板用 win.start + i 定位选中） */
  readonly visible: ComputedRef<T[]>;
  /** 截断提示（未截断 = undefined） */
  readonly hint: ComputedRef<string | undefined>;
}

/** 列表窗口视图（面板共用）：rows/sel 驱动，窗口跟随选中 */
export function useListWindow<T>(
  rows: MaybeRefOrGetter<readonly T[]>,
  sel: MaybeRefOrGetter<number>,
): ListWindow<T> {
  const win = computed(() => listWindow(toValue(rows).length, toValue(sel)));
  const visible = computed(() => toValue(rows).slice(win.value.start, win.value.end));
  const hint = computed(() => {
    const above = win.value.start;
    const below = toValue(rows).length - win.value.end;
    if (above === 0 && below === 0) return undefined;
    const parts: string[] = [];
    if (above > 0) parts.push(`↑ ${above} 行未显示`);
    if (below > 0) parts.push(`↓ ${below} 行未显示`);
    return `${parts.join(' · ')}（j/k 移动）`;
  });
  return { win, visible, hint };
}
