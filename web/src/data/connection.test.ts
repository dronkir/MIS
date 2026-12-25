import { describe, expect, it } from 'vitest';
import { connection, fatal, watchConnection } from './connection';
import { ApiError, type MiniMisApi } from './contract';

const api = (day: () => Promise<unknown>) => watchConnection({ day } as unknown as MiniMisApi);

describe('Связь с сервером', () => {
  it('обрыв виден сразу, отказ сервера обрывом не считается', async () => {
    await api(() => Promise.reject(new ApiError('OFFLINE', ''))).day('').catch(() => undefined);
    expect(connection().online).toBe(false);
    await api(() => Promise.reject(new ApiError('NOT_CONNECTED', ''))).day('').catch(() => undefined);
    expect(connection().online).toBe(false);
    await api(() => Promise.reject(new ApiError('NOT_FOUND', ''))).day('').catch(() => undefined);
    expect(connection().online).toBe(true);
  });

  it('экран закрывает только отказ, а не обрыв', () => {
    expect(fatal(new ApiError('OFFLINE', ''))).toBe(false);
    expect(fatal(new ApiError('PERMISSION_DENIED', ''))).toBe(true);
    expect(fatal(null)).toBe(false);
  });
});
