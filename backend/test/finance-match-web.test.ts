import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/finance';
import { SHORTAGE_CAUSES, WRITEOFF_REASONS, WRITEOFF_SHORTAGE } from '../../web/src/domain/materials';
import { firstShortDay } from '../src/modules/finance/balance';
import * as api from '../src/modules/finance/finance.dto';
import * as stock from '../src/modules/materials/materials.dto';

it('статьи и причины списания на экране те же, что принимает сервер', () => {
  expect(api.INCOME_CATEGORIES).toEqual(web.INCOME_CATEGORIES);
  expect(api.EXPENSE_CATEGORIES).toEqual(web.EXPENSE_CATEGORIES);
  expect([api.MATERIALS_CATEGORY, api.FEE_CATEGORY, api.PATIENT_CATEGORY]).toEqual([web.MATERIALS_CATEGORY, web.FEE_CATEGORY, web.PATIENT_CATEGORY]);
  expect(stock.WRITEOFF_REASONS).toEqual(WRITEOFF_REASONS);
  expect([stock.WRITEOFF_SHORTAGE, stock.SHORTAGE_CAUSES]).toEqual([WRITEOFF_SHORTAGE, SHORTAGE_CAUSES]);
});

it('первый день без денег демо и сервер считают одинаково', () => {
  let x = 7;
  const r = (n: number) => (x = (x * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
  const op = (id: number): web.FinOperation => {
    const kind = r(3) === 0 ? 'expense' : 'income';
    // Строка кассы бывает отрицательной: за день вернули больше, чем приняли.
    const amountKop = 1 + r(100) - (kind === 'income' && r(4) === 0 ? 100 : 0);
    return { id: `${id}`, number: '', kind, date: `2027-02-0${1 + r(9)}`, accountId: 'a', amountKop, createdBy: '', createdAt: '' };
  };
  const changes = (ops: web.FinOperation[]) => ops.map((o) => ({ date: o.date, deltaKop: web.effectOn(o, 'a') }));
  let short = 0;
  for (let n = 0; n < 500; n++) {
    const current = Array.from({ length: r(8) }, (_, i) => op(i));
    const added = [op(100)];
    const day = firstShortDay(changes(current), changes(added));
    if (day) short++;
    expect(day, `случай ${n}`).toBe(web.firstNegativeDay([...current, ...added], 'a', current));
  }
  expect(short).toBeGreaterThan(50);
});
