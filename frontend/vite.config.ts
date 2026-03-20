import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      // 将前端请求 /api/* 代理到本地 Express（默认 3000）
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  }
});

