import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Внутри Shadow DOM нет :root, html и body: токены и базовые стили вешаем на корневой элемент кабинета. */
const forShadowDom: Plugin = {
  name: 'minimis-shadow-css',
  enforce: 'post',
  generateBundle(_, bundle) {
    for (const f of Object.values(bundle)) {
      if (f.type === 'asset' && f.fileName.endsWith('.css')) f.source = String(f.source).replace(/:root|(?<![\w.-])(?:html|body)(?=\{)/g, '.minimis-root');
    }
  },
};

/** Кабинет пациента для сайта на Битриксе: один скрипт и один файл стилей в папке компонента. */
export default defineConfig({
  plugins: [react(), forShadowDom],
  define: { 'process.env.NODE_ENV': '"production"' },
  publicDir: false,
  build: {
    outDir: '../site/bitrix/local/components/minimis/cabinet/templates/.default/app',
    emptyOutDir: true,
    lib: { entry: 'src/features/cabinet/embed.tsx', name: 'MinimisCabinet', formats: ['iife'], fileName: () => 'cabinet.js', cssFileName: 'cabinet' },
  },
});
