import { invalid } from '../../common/errors';

/** FDI, как видит врач: 18→11 | 21→28 и 48→41 | 31→38. */
const JAWS = [
  [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28],
  [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38],
] as const;
export const FDI = new Set<number>(JAWS.flat());
const HINT = 'Зуб: номер от 11 до 48, например «36», «36, 37» или «14–16».';

/** «36», «36, 37», «14–16» (мост, через середину тоже: «12–22»). Пусто — услуга не привязана к зубу. */
export function parseTeeth(text: string): number[] {
  const teeth = new Set<number>();
  for (const part of text.replace(/\s*[-–—]\s*/g, '-').split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d\d)(?:-(\d\d))?$/.exec(part);
    if (!m) throw invalid(HINT);
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    const jaw: readonly number[] | undefined = JAWS.find((j) => (j as readonly number[]).includes(from) && (j as readonly number[]).includes(to));
    if (!jaw) throw invalid(HINT);
    const [a, b] = [jaw.indexOf(from), jaw.indexOf(to)].sort((x, y) => x - y) as [number, number];
    for (const t of jaw.slice(a, b + 1)) teeth.add(t);
  }
  return [...teeth];
}

export const formatTeeth = (teeth: number[]) => teeth.join(', ');
