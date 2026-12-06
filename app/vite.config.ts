import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const TILE_PATH_RE = /^\/api\/tiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})(@2x)?\.png$/;

export default defineConfig(({ mode }) => {
  // Load non-VITE_ env vars server-side only (never exposed to browser bundle)
  const env = loadEnv(mode, process.cwd(), '');
  const cartoKey = env.CARTO_API_KEY?.trim() || '';

  const tileProxy = {
    '/api/tiles': {
      target: 'https://a.basemaps.cartocdn.com',
      changeOrigin: true,
      rewrite: (path: string) => {
        const match = TILE_PATH_RE.exec(path);
        if (!match) return '/invalid-tile-path';
        const [, z, x, y, scale = ''] = match;
        const tilePath = `/dark_all/${z}/${x}/${y}${scale}.png`;
        return cartoKey ? `${tilePath}?key=${encodeURIComponent(cartoKey)}` : tilePath;
      },
    },
  };

  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: false,
      proxy: tileProxy,
    },
    preview: {
      proxy: tileProxy,
    },
  };
});
