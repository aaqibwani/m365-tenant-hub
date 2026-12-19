import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// envDir points at the repo root so VITE_CLIENT_ID is read from the shared .env.
export default defineConfig({
  plugins: [react()],
  envDir: '..',
  server: { port: 5173, proxy: { '/api': 'http://localhost:3001' } },
});
