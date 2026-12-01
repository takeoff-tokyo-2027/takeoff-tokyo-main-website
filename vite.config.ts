import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { uiFonts } from './scripts/ui-fonts.mjs';

export default defineConfig({
  plugins: [
    uiFonts(),
    react(),
    {
      name: 'require-production-auth-config',
      apply: 'build',
      configResolved({ mode, env }) {
        if (mode !== 'production') return;
        const missing = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'].filter(
          (name) => !env[name]?.trim(),
        );
        if (missing.length)
          throw new Error(
            `Production sign-in requires these build variables: ${missing.join(', ')}`,
          );
      },
    },
  ],
  server: {
    port: 3000,
    host: true,
  },
});
