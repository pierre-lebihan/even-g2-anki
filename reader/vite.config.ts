import { defineConfig } from 'vite';

export default defineConfig({
  root: 'reader',
  base: './',
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2022' },
});
