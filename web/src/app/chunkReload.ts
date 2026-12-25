/**
 * Устаревшая сборка после выкладки.
 *
 * Экраны грузятся по требованию (TL-3), а у файлов экранов в имени хеш сборки. После новой выкладки
 * старых файлов на хостинге уже нет, и вкладка, открытая на прошлой версии, падает при переходе
 * на ещё не открытый экран: «Failed to fetch dynamically imported module». Лечится перезагрузкой:
 * браузер получит новый index.html и новые имена файлов.
 *
 * Перезагружаем сами, но не чаще раза в минуту: если файл не грузится по другой причине
 * (нет сети), страница не должна перезагружаться по кругу.
 */

const RELOAD_KEY = 'minimis.chunk-reload-at';
const PATH_KEY = 'minimis.chunk-reload-path';
const MIN_INTERVAL_MS = 60_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading chunk .* failed/i;

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return CHUNK_ERROR.test(message);
}

function storage(): Storage | null {
  try {
    const s = window.sessionStorage;
    s.setItem('minimis.storage-probe', '1');
    s.removeItem('minimis.storage-probe');
    return s;
  } catch {
    return null;
  }
}

/**
 * Перезагружает страницу, если в последнюю минуту этого ещё не делали.
 * Возвращает false, когда перезагрузка не запущена: уже пробовали или негде запомнить попытку
 * (без памяти нельзя гарантировать, что не будет цикла). Тогда решает человек кнопкой.
 * `path` — экран, на который вернуться после перезагрузки (нужно для маршрутизации в памяти).
 */
export function reloadOnce(path?: string): boolean {
  const s = storage();
  if (!s) return false;
  const last = Number(s.getItem(RELOAD_KEY) ?? 0);
  if (Date.now() - last < MIN_INTERVAL_MS) return false;
  s.setItem(RELOAD_KEY, String(Date.now()));
  if (path) s.setItem(PATH_KEY, path);
  window.location.reload();
  return true;
}

/** Экран, на котором были до автоматической перезагрузки. Читается один раз. */
export function takePathBeforeReload(): string | null {
  const s = storage();
  if (!s) return null;
  const path = s.getItem(PATH_KEY);
  s.removeItem(PATH_KEY);
  return path && path.startsWith('/') ? path : null;
}

/** Vite сообщает о несработавшей подгрузке файлов событием vite:preloadError. */
export function installChunkReloadHandler(currentPath: () => string | undefined) {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnce(currentPath())) event.preventDefault();
  });
}
