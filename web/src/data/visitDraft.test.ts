import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Encounter } from '../domain/types';
import { api } from './api';
import { ApiError } from './contract';
import { flushDrafts, hasUnsavedDrafts, openVisitDraft } from './visitDraft';

let n = 0;
const server = (p: Partial<Encounter> = {}): Encounter => ({
  appointmentId: `v${++n}`,
  complaints: '',
  anamnesis: '',
  objective: '',
  treatment: '',
  recommendations: '',
  diagnoses: [],
  recallWeeks: null,
  versions: 0,
  ...p,
});
const text = (treatment: string) => (e: Encounter) => ({ ...e, treatment });
const lost = () => new ApiError('OFFLINE', 'Нет связи');

beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  vi.spyOn(api, 'saveDraft').mockResolvedValue('t');
  await flushDrafts();
  vi.restoreAllMocks();
  vi.useRealTimers();
  sessionStorage.clear();
});

describe('Черновик приёма', () => {
  it('сохраняется сам, одним запросом на серию правок', async () => {
    const save = vi.spyOn(api, 'saveDraft').mockResolvedValue('2027-02-08T09:00:00Z');
    const d = openVisitDraft('u', server());
    d.edit(text('П'));
    d.edit(text('Пл'));
    expect(hasUnsavedDrafts()).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![1].treatment).toBe('Пл');
    expect(d.state).toMatchObject({ status: 'saved', savedAt: '2027-02-08T09:00:00Z' });
  });

  it('при обрыве связи текст остаётся и уходит на сервер, когда связь вернулась', async () => {
    const save = vi.spyOn(api, 'saveDraft').mockRejectedValueOnce(lost()).mockResolvedValue('t');
    const e = server();
    const d = openVisitDraft('u', e);
    d.edit(text('Пломба'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(d.state.status).toBe('failed');
    // Врач ушёл с экрана и вернулся: сервер отдал старый текст.
    expect(openVisitDraft('u', e).state.encounter.treatment).toBe('Пломба');
    await vi.advanceTimersByTimeAsync(6000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(d.state.status).toBe('saved');
  });

  it('правка во время сохранения не теряется, запросы не обгоняют друг друга', async () => {
    let release = (_: string) => {};
    const save = vi.spyOn(api, 'saveDraft').mockImplementationOnce(() => new Promise((r) => (release = r))).mockResolvedValue('t');
    const d = openVisitDraft('u', server());
    d.edit(text('один'));
    await vi.advanceTimersByTimeAsync(3000);
    d.edit(text('два'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    release('t');
    await vi.advanceTimersByTimeAsync(3000);
    expect(save.mock.calls.at(-1)![1].treatment).toBe('два');
  });

  it('после закрытия приёма автосохранение не приходит, а неудачное закрытие текст не теряет', async () => {
    const save = vi.spyOn(api, 'saveDraft').mockResolvedValue('t');
    const d = openVisitDraft('u', server());
    d.edit(text('итог'));
    await expect(d.close(() => Promise.reject(lost()))).rejects.toThrow();
    expect(d.dirty).toBe(true);
    const send = vi.fn().mockResolvedValue(undefined);
    await d.close(send);
    expect(send.mock.calls[0]![0].treatment).toBe('итог');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
  });

  it('в хранилище браузера попадают только ключи услуг, чужой врач их не видит', () => {
    vi.spyOn(api, 'saveDraft').mockResolvedValue('t');
    const e = server();
    const d = openVisitDraft('u', e);
    d.edit(text('секрет'));
    d.setServices(() => ['plan:1']);
    expect(JSON.stringify({ ...sessionStorage })).toContain('plan:1');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('секрет');
    expect(openVisitDraft('other', e).state.services).toEqual([]);
  });
});
