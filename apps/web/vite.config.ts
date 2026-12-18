import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // browser-safe parser: imports only @shortpaid/core (no Stellar SDK, no Node APIs)
      '@shortpaid/parse': new URL('../../packages/stellar/src/parse.ts', import.meta.url).pathname,
      '@docs': new URL('../../docs', import.meta.url).pathname,
    },
  },
  server: { fs: { allow: ['../..'] } },
  build: { target: 'es2022', sourcemap: false },
});
