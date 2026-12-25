import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Encounter } from '../domain/types';
import { api } from './api';
import { isLost } from './connection';

/** Как часто уходит на сервер набираемый дневник: не дольше этого текст живёт только в браузере. */
const SAVE_MS = 2500;
const RETRY_MS = 5000;

export type DraftStatus = 'saved' | 'dirty' | 'saving' | 'failed';
interface DraftState {
  encounter: Encounter;
  /** Ключи выбранных услуг: «plan:id» или «consult:id». Названия и цены берутся из плана при показе. */
  services: string[];
  status: DraftStatus;
  savedAt?: string;
}

/**
 * Черновик открытого приёма. Живёт вне экрана: уход со страницы, автовыход и обрыв связи его не стирают.
 * Медицинский текст на диск браузера не пишется, компьютер в кабинете общий.
 */
class VisitDraft {
  state: DraftState;
  private saved: Encounter;
  private timer?: ReturnType<typeof setTimeout>;
  private inflight?: Promise<void>;
  private closed = false;
  private listeners = new Set<() => void>();

  constructor(
    private readonly id: string,
    private readonly storageKey: string,
    server: Encounter,
  ) {
    this.saved = server;
    this.state = { encounter: server, services: readKeys(storageKey), status: 'saved', savedAt: server.draftSavedAt };
  }

  get dirty() {
    return this.state.encounter !== this.saved;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private set(patch: Partial<DraftState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  /** Текст с сервера принимается, только если здесь нет несохранённого. */
  adopt(server: Encounter) {
    if (this.dirty || this.inflight) return;
    this.saved = server;
    this.set({ encounter: server, savedAt: server.draftSavedAt });
  }

  edit = (fn: (e: Encounter) => Encounter) => {
    this.set({ encounter: fn(this.state.encounter), status: this.inflight ? 'saving' : 'dirty' });
    this.schedule();
  };

  setServices = (fn: (keys: string[]) => string[]) => {
    this.set({ services: fn(this.state.services) });
    writeKeys(this.storageKey, this.state.services);
  };

  private schedule(ms = SAVE_MS) {
    if (!this.closed) this.timer ??= setTimeout(() => void this.flush().catch(() => undefined), ms);
  }

  private stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Сохранить сейчас. Запросы идут по одному, иначе старый текст может лечь поверх нового. */
  flush = async (): Promise<void> => {
    this.stop();
    while (this.inflight) await this.inflight.catch(() => undefined);
    if (this.closed || !this.dirty) return;
    this.inflight = this.save();
    await this.inflight;
  };

  private async save() {
    const sent = this.state.encounter;
    this.set({ status: 'saving' });
    try {
      const savedAt = await api.saveDraft(this.id, sent);
      this.saved = sent;
      this.inflight = undefined;
      this.set({ savedAt, status: this.dirty ? 'dirty' : 'saved' });
      if (this.dirty) this.schedule();
    } catch (e) {
      this.inflight = undefined;
      this.set({ status: 'failed' });
      if (isLost(e)) this.schedule(RETRY_MS);
      throw e;
    }
  }

  /** Закрытие приёма отправляет текст само: автосохранение не должно прийти на сервер после него. */
  async close(send: (e: Encounter) => Promise<void>) {
    this.stop();
    await this.inflight?.catch(() => undefined);
    this.stop();
    this.closed = true;
    try {
      await send(this.state.encounter);
    } catch (e) {
      this.closed = false;
      if (this.dirty) this.schedule();
      throw e;
    }
    this.saved = this.state.encounter;
    writeKeys(this.storageKey, []);
  }

  get finished() {
    return this.closed;
  }
}

const drafts = new Map<string, VisitDraft>();

export function openVisitDraft(userId: string, server: Encounter): VisitDraft {
  const key = `${userId}:${server.appointmentId}`;
  const known = drafts.get(key);
  if (known && !known.finished) {
    known.adopt(server);
    return known;
  }
  const draft = new VisitDraft(server.appointmentId, `minimis.visit.services.${key}`, server);
  drafts.set(key, draft);
  return draft;
}

export function useVisitDraft(draft: VisitDraft) {
  const state = useSyncExternalStore(draft.subscribe, useCallback(() => draft.state, [draft]));
  // Врач ушёл со страницы: недописанное сохраняется сразу, без ожидания таймера.
  useEffect(() => () => void draft.flush().catch(() => undefined), [draft]);
  return state;
}

export const hasUnsavedDrafts = () => [...drafts.values()].some((d) => d.dirty);

/** Перед выходом из системы: сохранить всё, что удастся, сохранённое забыть. */
export async function flushDrafts() {
  await Promise.allSettled([...drafts.values()].map((d) => d.flush()));
  for (const [key, d] of drafts) if (!d.dirty) drafts.delete(key);
}

window.addEventListener('beforeunload', (e) => {
  if (hasUnsavedDrafts()) e.preventDefault();
});

function readKeys(key: string): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeKeys(key: string, keys: string[]) {
  try {
    if (keys.length > 0) sessionStorage.setItem(key, JSON.stringify(keys));
    else sessionStorage.removeItem(key);
  } catch {
    /* хранилище недоступно: список услуг проживёт до перезагрузки страницы */
  }
}
