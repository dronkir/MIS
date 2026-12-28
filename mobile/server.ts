/**
 * Адрес сервера вшивается в приложение при сборке и потом не меняется, поэтому ошибку ловим здесь.
 * Сборка для магазина без адреса не проходит: иначе пациенты «записывались» бы в демо.
 */
export function serverOf(mode: string, value: string | undefined): string {
  const server = value?.trim().replace(/\/$/, '') ?? '';
  if (!server) {
    if (mode === 'release') throw new Error('Сборка для магазина: укажите MINIMIS_SERVER=https://адрес-шлюза');
    return '';
  }
  const url = new URL(server);
  if (url.origin !== server) throw new Error(`MINIMIS_SERVER: нужен только адрес без пути, например ${url.origin}`);
  // По http сеанс и жалобы пациента прочитает любой в той же сети. Для проверки на компьютере разработчика можно.
  if (url.protocol !== 'https:' && (mode === 'release' || !['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('MINIMIS_SERVER: нужен адрес https://');
  return server;
}

/** Приложение обращается только к своим файлам и к серверу клиники. */
export const csp = (server: string) =>
  [
    "default-src 'none'",
    "script-src 'self'",
    // React ставит размеры прямо на элементы.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${server && ` ${server}`}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
