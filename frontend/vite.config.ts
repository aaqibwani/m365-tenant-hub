import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// envDir points at the repo root so VITE_CLIENT_ID is read from the shared .env.
// In dev, /api is proxied to VITE_API_URL (Render) or the local backend.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', '');
  const apiTarget = (env.VITE_API_URL || 'http://localhost:3001').replace(/\/$/, '');

  return {
    plugins: [react()],
    envDir: '..',
    server: {
      port: 5173,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true, secure: true },
      },
    },
  };
});
