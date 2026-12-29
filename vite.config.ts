import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The app and its server share one address: in development Vite passes /api on, in production the server serves dist/.
export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
  server: { proxy: { '/api': `http://127.0.0.1:${process.env.PORT ?? 8787}` } },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
