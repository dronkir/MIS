const KEY = 'minimis.report-columns';

/** Скрытые столбцы по таблицам. Живут в браузере: на общем компьютере настройка общая. */
export function loadColumns(): Record<string, string[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return Object.fromEntries(Object.entries(saved ?? {}).filter((x): x is [string, string[]] => Array.isArray(x[1])));
  } catch {
    return {};
  }
}

export function saveColumns(columns: Record<string, string[]>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(columns));
  } catch {
    // Хранилище закрыто настройками браузера: выбор действует до перезагрузки страницы.
  }
}
