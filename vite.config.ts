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
      }
    };
});
