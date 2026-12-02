import { defineConfig } from 'vite';
import { localAnkiPlugin } from './server/localAnkiPlugin';

export default defineConfig({
  plugins: [localAnkiPlugin()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
});
