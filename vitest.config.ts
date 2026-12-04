import { defineConfig } from 'vitest/config';
import vue from 'unplugin-vue/vite';

// 测试独立于 vite.config.ts（后者含 @vue-tui/vite 插件，仅用于 TUI 开发/构建）
// vue()：编译 .vue SFC（M2-T4 TUI 组件渲染冒烟需要），与 tsdown 构建同用 unplugin-vue
export default defineConfig({
  plugins: [vue()],
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
