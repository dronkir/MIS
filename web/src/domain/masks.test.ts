import { describe, expect, it } from 'vitest';
import { checkBirthDate, maskDate, maskPhone, phoneError } from './masks';

describe('маска телефона', () => {
  it.each([
    ['89000001234', '+7 900 000-12-34'],
    ['+7 (900) 000-12-34', '+7 900 000-12-34'],
    ['9000001234', '+7 900 000-12-34'],
    ['7900', '+7 900'],
    ['900000', '+7 900 000'],
    ['9000001', '+7 900 000-1'],
    ['8900000123489', '+7 900 000-12-34'],
    ['', ''],
  ])('%s → %s', (raw, masked) => expect(maskPhone(raw)).toBe(masked));

  it('неполный номер — ошибка, полный — нет', () => {
    expect(phoneError('+7 900 000')).toMatch(/10 цифр/);
    expect(phoneError('+7 900 000-12-34')).toBeNull();
    expect(phoneError('+7 116 123-45-67')).toMatch(/код/);
  });
});

describe('маска даты рождения', () => {
  it.each([
    ['1', '1'],
    ['14', '14'],
    ['140', '14.0'],
    ['1405', '14.05'],
    ['14051992', '14.05.1992'],
    ['14.05.1992', '14.05.1992'],
    ['14/05/1992', '14.05.1992'],
    ['140519921', '14.05.1992'],
  ])('%s → %s', (raw, masked) => expect(maskDate(raw)).toBe(masked));

  it('проверяет реальность даты', () => {
    const today = '2027-02-08';
    expect(checkBirthDate('14.05.1992', today)).toEqual({ iso: '1992-05-14' });
    expect(checkBirthDate('31.02.1992', today)).toHaveProperty('error');
    expect(checkBirthDate('01.01.2030', today)).toEqual({ error: 'Дата рождения не может быть в будущем' });
    expect(checkBirthDate('01.01.1890', today)).toEqual({ error: 'Проверьте год рождения' });
  });
});
