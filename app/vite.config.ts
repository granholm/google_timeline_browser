import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const VTILE_PATH_RE = /^\/api\/vtiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.mvt$/;
const CARTO_VTILE_BASE = '/v/20261118-01/vectortiles/carto.streets/v2';

export default defineConfig(({ mode }) => {
  // Load non-VITE_ env vars server-side only (never exposed to browser bundle)
  const env = loadEnv(mode, process.cwd(), '');
  const cartoKey = env.CARTO_API_KEY?.trim() || '';

  const tileProxy = {
    '/api/vtiles': {
      target: 'https://tiles.basemaps.cartocdn.com',
      changeOrigin: true,
      rewrite: (path: string) => {
        const match = VTILE_PATH_RE.exec(path);
        if (!match) return '/invalid-tile-path';
        const [, z, x, y] = match;
        const tilePath = `${CARTO_VTILE_BASE}/${z}/${x}/${y}.mvt`;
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
