import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isChunkLoadError, reloadOnce, takePathBeforeReload } from './chunkReload';

describe('устаревшая сборка после выкладки', () => {
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    reload.mockReset();
    vi.stubGlobal('location', { ...window.location, reload });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('узнаёт ошибку подгрузки экрана в Chrome, Firefox и Safari', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/PatientsPage-DsrBHG9U.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('перезагружает один раз и возвращает на тот же экран', () => {
    expect(reloadOnce('/patients')).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(takePathBeforeReload()).toBe('/patients');
    expect(takePathBeforeReload()).toBeNull();
  });

  it('не перезагружает по кругу, если файл так и не загрузился', () => {
    reloadOnce('/patients');
    expect(reloadOnce('/patients')).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
