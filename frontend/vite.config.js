import { defineConfig } from 'vite';

// `base` must match where the app is served. GitHub Pages project sites live under
// /<repo>/, so the CI workflow sets VITE_BASE=/<repo>/. Locally it stays '/'.
// The dev server proxies /api to the DuckDB backend (VITE_API_TARGET) so the
// frontend can use same-origin relative URLs in development.
export default defineConfig({
  base: process.env.VITE_BASE || '/',
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET || 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
