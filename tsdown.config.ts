import { defineConfig } from 'tsdown';
import vue from 'unplugin-vue/rolldown';

export default defineConfig({
  entry: ['src/main.ts', 'src/bin.ts', 'src/api.ts', 'src/tui/main.ts'],
  format: 'esm',
  outDir: 'dist',
  clean: true,
  platform: 'node',
  external: ['ssh2'],
  plugins: [vue()],
});
