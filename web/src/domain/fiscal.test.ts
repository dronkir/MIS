import { describe, expect, it } from 'vitest';
import { changeKop, discountOf, planPayment } from './fiscal';

const visit = [
  { id: 'endo', name: 'Эндо', dueKop: 790_000, today: true },
  { id: 'anest', name: 'Анестезия', dueKop: 160_000, today: true },
];
const debt = { id: 'old', name: 'Долг', dueKop: 240_000, today: false };

describe('planPayment: признак расчёта ставит система (КСС-04)', () => {
  it('всё оплачено картой: «Полный расчёт» за визит и отдельный чек «Оплата кредита» за долг', () => {
    const plan = planPayment([...visit, debt], [{ kind: 'card', amountKop: 1_190_000 }]);
    expect(plan.receipts).toHaveLength(2);
    expect(plan.receipts[0].lines.map((l) => l.attribute)).toEqual(['Полный расчёт', 'Полный расчёт']);
    expect(plan.receipts[1].lines[0].attribute).toBe('Оплата кредита');
    expect(plan.creditKop).toBe(0);
    expect(plan.overpayKop).toBe(0);
  });

  it('частичная оплата: «Частичный расчёт и кредит», остаток в долг, долг прошлых визитов не гасится', () => {
    const plan = planPayment([...visit, debt], [{ kind: 'cash', amountKop: 700_000 }]);
    expect(plan.receipts).toHaveLength(1);
    expect(plan.receipts[0].lines[0]).toMatchObject({ attribute: 'Частичный расчёт и кредит', paidKop: 700_000, creditKop: 90_000 });
    expect(plan.receipts[0].lines[1]).toMatchObject({ attribute: 'Передача в кредит', paidKop: 0 });
    expect(plan.creditKop).toBe(1_190_000 - 700_000);
  });

  it('ничего не оплачено: «Передача в кредит» на все услуги визита', () => {
    const plan = planPayment(visit, []);
    expect(plan.receipts[0].lines.every((l) => l.attribute === 'Передача в кредит')).toBe(true);
    expect(plan.paidKop).toBe(0);
  });

  it('аванс зачитывается только в услуги визита: «Полный расчёт, зачёт предоплаты»', () => {
    const plan = planPayment([...visit, debt], [{ kind: 'advance', amountKop: 790_000 }, { kind: 'card', amountKop: 400_000 }]);
    expect(plan.receipts[0].lines[0].attribute).toBe('Полный расчёт, зачёт предоплаты');
    expect(plan.receipts[0].lines[1].attribute).toBe('Полный расчёт');
    expect(plan.receipts[1].lines[0]).toMatchObject({ attribute: 'Оплата кредита', paidKop: 240_000 });
    expect(plan.overpayKop).toBe(0);
  });

  it('смешанная оплата: банк расходуется первым, наличные последними', () => {
    const plan = planPayment([...visit, debt], [
      { kind: 'cash', amountKop: 290_000 },
      { kind: 'card', amountKop: 900_000 },
    ]);
    expect(plan.receipts[0].tenders).toEqual([
      { kind: 'card', amountKop: 900_000 },
      { kind: 'cash', amountKop: 50_000 },
    ]);
    expect(plan.receipts[1].tenders).toEqual([{ kind: 'cash', amountKop: 240_000 }]);
  });

  it('переплата не разносится молча', () => {
    const plan = planPayment(visit, [{ kind: 'cash', amountKop: 1_000_000 }]);
    expect(plan.overpayKop).toBe(50_000);
  });
});

describe('скидка и сдача', () => {
  it('процентная скидка округляется до рубля в пользу пациента', () => {
    expect(discountOf([790_050], 5)).toEqual([39_600]);
    expect(discountOf([790_000, 160_000], 15, 130_000)).toEqual([118_500, 11_500]);
  });
  it('сдача не бывает отрицательной', () => {
    expect(changeKop(290_000, 300_000)).toBe(10_000);
    expect(changeKop(290_000, 100_000)).toBe(0);
  });
});
