import { describe, expect, it } from 'vitest';
import { DEFAULTS, parseReply, type Settings, tzOffset, visitWindow, wrongVars } from './reminder-rules';

const msk = (s: string) => new Date(`${s}:00+03:00`);
const window = (code: 'visit_24h' | 'visit_2h', start: string, s: Settings = DEFAULTS) => visitWindow(code, msk(start), s, 'Europe/Moscow');
const withValue = (code: 'visit_24h' | 'visit_2h', value: number): Settings => ({ ...DEFAULTS, rules: { ...DEFAULTS.rules, [code]: { ...DEFAULTS.rules[code], value } } });

describe('Когда напоминать', () => {
  it('первое — за сутки и до второго, второе — за два часа и до визита', () => {
    expect(window('visit_24h', '2027-02-08T14:00')).toEqual({ from: msk('2027-02-07T14:00'), until: msk('2027-02-08T12:00') });
    expect(window('visit_2h', '2027-02-08T14:00')).toEqual({ from: msk('2027-02-08T12:00'), until: msk('2027-02-08T14:00') });
  });
  it('второе ждёт конца тихих часов, а к визиту в 9:00 не успевает', () => {
    expect(window('visit_2h', '2027-02-08T10:00')?.from).toEqual(msk('2027-02-08T09:00'));
    expect(window('visit_2h', '2027-02-08T09:00')).toBeNull();
    expect(window('visit_24h', '2027-02-08T09:00')?.until).toEqual(msk('2027-02-08T09:00'));
  });
  it('«ждём вас сегодня» накануне не уходит', () => {
    expect(window('visit_2h', '2027-02-08T09:30', withValue('visit_2h', 12))).toBeNull();
  });
  it('часовой пояс клиники', () => {
    // Секунды не влияют: иначе во второй половине минуты смещение выходило на минуту меньше.
    for (const at of ['2027-02-08T09:00:00Z', '2027-02-08T09:00:31Z', '2027-02-08T09:00:59.999Z']) {
      expect(tzOffset('Europe/Moscow', new Date(at))).toBe(180);
      expect(tzOffset('Asia/Yekaterinburg', new Date(at))).toBe(300);
    }
  });
});

it('ответы пациента', () => {
  expect(['1', ' 1. ', 'Приду!', 'да'].map(parseReply)).toEqual(['yes', 'yes', 'yes', 'yes']);
  expect(['2', 'отмена'].map(parseReply)).toEqual(['no', 'no']);
  expect(parseReply('СТОП')).toBe('stop');
  expect(['12', 'опоздаю на 1 час', ''].map(parseReply)).toEqual([null, null, null]);
});

it('в повторном визите нет даты и времени, диагноза нет нигде', () => {
  expect(wrongVars('recall', '{имя} {дата} {время}')).toEqual(['{дата}', '{время}']);
  expect(wrongVars('visit_24h', '{имя} {диагноз}')).toEqual(['{диагноз}']);
});
