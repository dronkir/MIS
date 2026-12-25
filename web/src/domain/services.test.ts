import { describe, expect, it } from 'vitest';
import { groupByCategory, includesText, isComposite, OTHER_CATEGORY } from './services';
import type { Service } from './types';

const svc = (id: string, category?: string, includes?: string[]): Service => ({ id, code: id, name: id, durationMin: 30, priceKop: 100, idsKind: 'therapy', category, includes });

describe('составные услуги', () => {
  it('группирует прейскурант по разделам в порядке появления, без категории — в «Отдельные услуги»', () => {
    const groups = groupByCategory([svc('a'), svc('b', 'Пульпит'), svc('c', 'Кариес'), svc('d', 'Пульпит')]);
    expect(groups.map(([k, v]) => [k, v.map((x) => x.id)])).toEqual([
      [OTHER_CATEGORY, ['a']],
      ['Пульпит', ['b', 'd']],
      ['Кариес', ['c']],
    ]);
  });

  it('составная — только услуга с непустым составом', () => {
    expect(isComposite(svc('a'))).toBe(false);
    expect(isComposite(svc('a', 'X', []))).toBe(false);
    expect(isComposite(svc('a', 'X', ['Анестезия']))).toBe(true);
  });

  it('состав одной строкой для печати', () => {
    expect(includesText(['Анестезия', 'Пломба'])).toBe('Анестезия; Пломба');
    expect(includesText(undefined)).toBe('');
  });
});
