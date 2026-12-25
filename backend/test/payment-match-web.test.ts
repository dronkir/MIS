import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/fiscal';
import { discountOf, planPayment, type TenderMethod } from '../src/modules/billing/plan-payment';

function random(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((x / 2_147_483_648) * n);
  };
}

it('экран показывает те же чеки, признаки и скидку, что проводит сервер', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const r = random(seed);
    const lines = Array.from({ length: 1 + r(5) }, (_, i) => ({ id: `s${i}`, name: `Услуга ${i}`, dueKop: 1 + r(900_000), today: r(3) > 0 }));
    const due = lines.reduce((s, l) => s + l.dueKop, 0);
    const today = lines.filter((l) => l.today).reduce((s, l) => s + l.dueKop, 0);
    const tenders = [
      { kind: 'advance' as TenderMethod, amountKop: r(2) ? r(today + 1) : 0 },
      { kind: 'cash' as TenderMethod, amountKop: r(due) },
      { kind: 'card' as TenderMethod, amountKop: r(due) },
    ].filter((t) => t.amountKop > 0);
    const shown = web.planPayment(lines, tenders);
    const done = planPayment(lines, tenders);
    expect(done.receipts, `случай ${seed}`).toEqual(shown.receipts.map(({ totalKop: _, ...x }) => x));
    expect(done.overpayKop).toBe(shown.overpayKop);

    const [percent, max] = [1 + r(99), r(2) ? 1 + r(200_000) : undefined];
    const amounts = lines.map((l) => l.dueKop);
    expect(discountOf(amounts, percent, max)).toEqual(web.discountOf(amounts, percent, max));
  }
});
