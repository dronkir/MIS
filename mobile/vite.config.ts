import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import pkg from './package.json' with { type: 'json' };
import { csp, serverOf } from './server.ts';

/** Экраны лежат в web/, здесь только оболочка для телефона. */
export default defineConfig(({ mode, command }) => {
  const server = serverOf(mode, process.env.MINIMIS_SERVER);
  return {
    plugins: [
      react(),
      {
        name: 'minimis-csp',
        transformIndexHtml: () => (command === 'build' ? [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp(server) }, injectTo: 'head-prepend' as const }] : []),
      },
    ],
    define: { __SERVER__: JSON.stringify(server), __VERSION__: JSON.stringify(pkg.version) },
    resolve: { dedupe: ['react', 'react-dom', '@tanstack/react-query'] },
    // Старше этих версий приложение не запускается: см. minWebViewVersion и IPHONEOS_DEPLOYMENT_TARGET.
    build: { outDir: 'www', target: ['chrome111', 'safari16.4'] },
    server: { port: 5174 },
    test: { environment: 'node' },
  };
});
