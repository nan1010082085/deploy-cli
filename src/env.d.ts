/** Vue SFC 模块声明（typecheck 门禁用）：构建由 unplugin-vue/tsdown 编译 .vue，这里仅给 tsc 提供类型占位，不改运行时行为 */
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>;
  export default component;
}
