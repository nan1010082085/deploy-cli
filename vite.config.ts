import { defineConfig } from 'vite';
import vue from 'unplugin-vue/vite';
import vueTui from '@vue-tui/vite';

export default defineConfig({
  plugins: [
    vue(),
    // M2-T8 旧 UI 退役：dev 入口随新 TUI（缺省 'src/main.ts' 已删）
    vueTui({ entry: 'src/tui/main.ts' }),
  ],
});
