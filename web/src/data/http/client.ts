import { createApiClient } from '@minimis/api-client';
import { ApiError } from '../contract';

export const http = createApiClient('');

/**
 * НФ-06: экраны сами обновляются каждые 15–30 секунд, поэтому сервер продлевает сессию
 * только по признаку, что за рабочим местом есть человек.
 */
const ACTIVE_MS = 60_000;
let lastInput = Date.now();
if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, () => (lastInput = Date.now()), { passive: true, capture: true });
}

let onLost: () => void = () => undefined;
/** Сервер ответил, что сессии больше нет: истекла, отозвана или вход заблокирован. */
export function onSessionLost(fn: () => void) {
  onLost = fn;
}

http.use({
  onRequest({ request }) {
    if (Date.now() - lastInput < ACTIVE_MS) request.headers.set('X-User-Active', '1');
    return request;
  },
  onResponse({ request, response }) {
    if (response.status === 401 && !request.url.endsWith('/auth/login')) onLost();
  },
});

interface Problem {
  code?: string;
  detail?: string;
  details?: unknown;
}

/** Разворачивает ответ клиента: данные или ApiError с кодом сервера. */
export async function call<T>(request: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let r: Awaited<typeof request>;
  try {
    r = await request;
  } catch {
    throw new ApiError('OFFLINE', 'Нет связи с сервером клиники. Проверьте сеть и повторите.');
  }
  if (r.response.ok) return r.data as T;
  const p = (r.error ?? {}) as Problem;
  throw new ApiError(p.code ?? 'SERVER', p.detail ?? 'Сервер не ответил. Повторите через минуту.', p.details);
}
