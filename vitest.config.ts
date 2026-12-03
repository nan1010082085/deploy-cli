import { defineConfig } from 'vitest/config';

// 测试独立于 vite.config.ts（后者含 @vue-tui/vite 插件，仅用于 TUI 开发/构建）
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
