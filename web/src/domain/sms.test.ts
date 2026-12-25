import { describe, expect, it } from 'vitest';
import { smsSegments, unknownVars } from './sms';

describe('smsSegments', () => {
  it('кириллица: 70 символов в одной SMS, 67 в части длинной', () => {
    expect(smsSegments('а'.repeat(70)).segments).toBe(1);
    expect(smsSegments('а'.repeat(71)).segments).toBe(2);
    expect(smsSegments('а'.repeat(134)).segments).toBe(2);
    expect(smsSegments('а'.repeat(135)).segments).toBe(3);
  });
  it('латиница: 160 / 153', () => {
    expect(smsSegments('a'.repeat(160))).toMatchObject({ encoding: 'GSM-7', segments: 1 });
    expect(smsSegments('a'.repeat(161)).segments).toBe(2);
  });
  it('находит запрещённые подстановки', () => {
    expect(unknownVars('{имя}, ваш {диагноз}')).toEqual(['{диагноз}']);
  });
});
