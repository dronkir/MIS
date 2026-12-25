import { describe, expect, it } from 'vitest';
import { renderScript } from './script';

const tpl = { version: 2, text: 'К {doctor} ({specialty}) {date} в {time}, {address}, {price}. {unknown}', firstVisitText: 'Возьмите паспорт.' };
const vars = { doctor: 'Орлова Т. А.', specialty: 'терапевт', date: '8 февраля', time: '17:00', address: 'ул. Тестовая', price: '1 500 ₽', firstVisit: false };

describe('текст для оператора', () => {
  it('подставляет данные записи, неизвестные поля не трогает', () => {
    expect(renderScript(tpl, vars)).toEqual(['К Орлова Т. А. (терапевт) 8 февраля в 17:00, ул. Тестовая, 1 500 ₽. {unknown}']);
  });
  it('первичному пациенту добавляет блок про документы', () => {
    expect(renderScript(tpl, { ...vars, firstVisit: true })).toHaveLength(2);
  });
});
