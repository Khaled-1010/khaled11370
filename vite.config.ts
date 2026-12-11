import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => {
    return {
      base: './',
      server: {
        port: 3000,
        host: '0.0.0.0',
        // Never watch build outputs: locked/unsigned installers in release/ can
        // crash chokidar with EBUSY on Windows.
        watch: {
          ignored: [
            '**/release/**',
            '**/dist/**',
            '**/dist-ssr/**',
            '**/data/**',
            '**/*.exe',
            '**/*.blockmap',
            '**/erp_backup_*.json',
          ],
        },
      },
      plugins: [react()],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      },
      build: {
        // Keep large vendor/reporting dependencies in cacheable chunks.
        // This avoids shipping the entire application as one 1.8 MB entry bundle.
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/')) {
                return 'react-vendor';
              }
              if (id.includes('/node_modules/xlsx/')) {
                return 'xlsx-export';
              }
              if (id.includes('/node_modules/@google/genai/') || id.includes('/node_modules/nodemailer/')) {
                return 'integrations';
              }
              // Let Rollup share remaining dependencies to avoid circular vendor chunks.
              return undefined;
            },
          },
        },
      }
    };
});
