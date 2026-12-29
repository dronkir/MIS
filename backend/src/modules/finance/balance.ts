export interface Change {
  date: string;
  /** Плюс — деньги пришли на счёт, минус — ушли. */
  deltaKop: number;
}

/**
 * ФИН-05: первый день, на конец которого счёт уйдёт в минус из-за этих изменений. Проверяется каждый день,
 * а не только итог: иначе списание задним числом «съест» деньги, которых тогда ещё не было.
 *
 * Счёт может быть в минусе и без нас: наличные вернули пациенту, а в кассу их ещё не внесли. Такой минус
 * не мешает операциям, которые его не увеличивают. Совпадает с web/src/domain/finance.ts.
 */
export function firstShortDay(current: Change[], changes: Change[]): string | null {
  const days = [...new Set([...current, ...changes].map((x) => x.date))].sort();
  const sumOn = (list: Change[], day: string) => list.reduce((n, x) => (x.date === day ? n + x.deltaKop : n), 0);
  let [before, after] = [0, 0];
  for (const day of days) {
    const own = sumOn(current, day);
    before += own;
    after += own + sumOn(changes, day);
    if (after < 0 && after < before) return day;
  }
  return null;
}
