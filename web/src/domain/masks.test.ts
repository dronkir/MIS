import { describe, expect, it } from 'vitest';
import { checkBirthDate, maskDate, maskPhone, phoneError } from './masks';

describe('маска телефона', () => {
  it.each([
    ['89161234567', '+7 916 123-45-67'],
    ['+7 (916) 123-45-67', '+7 916 123-45-67'],
    ['9161234567', '+7 916 123-45-67'],
    ['7916', '+7 916'],
    ['916123', '+7 916 123'],
    ['9161234', '+7 916 123-4'],
    ['8916123456789', '+7 916 123-45-67'],
    ['', ''],
  ])('%s → %s', (raw, masked) => expect(maskPhone(raw)).toBe(masked));

  it('неполный номер — ошибка, полный — нет', () => {
    expect(phoneError('+7 916 123')).toMatch(/10 цифр/);
    expect(phoneError('+7 916 123-45-67')).toBeNull();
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
