import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

/**
 * 规范化部署子路径。
 * Vite 要求 base 以 / 开头，但 Git Bash 会把 `/agentops-platform/`
 * 自动转换成 Windows 路径（如 C:/Program Files/Git/agentops-platform），
 * 这里统一只保留最后一段目录名，避免本地构建产物引用错误路径。
 */
function normalizeBase(raw?: string): string {
  if (!raw) return '/';
  const segs = raw.replace(/\\/g, '/').split('/').filter(Boolean);
  const seg = segs[segs.length - 1] ?? '';
  return seg ? `/${seg}/` : '/';
}

/** GitHub Pages 对不存在的前端路由会返回 404，复制一份 index.html 作为兜底 */
function spaFallback(): Plugin {
  return {
    name: 'spa-404-fallback',
    apply: 'build',
    closeBundle() {
      const dist = resolve(rootDir, 'dist');
      const index = resolve(dist, 'index.html');
      if (existsSync(index)) copyFileSync(index, resolve(dist, '404.html'));
    },
  };
}

export default defineConfig(({ mode }) => {
  // 第三参数传 '' 表示读取全部环境变量（含 shell 中传入的 VITE_BASE）
  const env = loadEnv(mode, process.cwd(), '');
  const base = normalizeBase(env.VITE_BASE);

  return {
    base,
    plugins: [react(), spaFallback()],
    server: {
      proxy: {
        '/api': { target: 'http://localhost:3000', changeOrigin: true },
        '/health': { target: 'http://localhost:3000', changeOrigin: true },
      },
    },
    build: {
      chunkSizeWarningLimit: 1200,
    },
  };
});
