import { describe, expect, it } from 'vitest';
import { scheduleReminder } from './quiet-hours';

const MSK = 180;
const msk = (iso: string) => new Date(`${iso}+03:00`);

describe('scheduleReminder (НПМ-01)', () => {
  it('за 24 часа в рабочее время — без сдвига', () => {
    expect(scheduleReminder(msk('2027-02-09T14:00:00'), 24 * 60, MSK)).toEqual(msk('2027-02-08T14:00:00'));
  });

  it('визит в 9:30 — напоминание за 24 ч попадает на 9:30, без сдвига', () => {
    expect(scheduleReminder(msk('2027-02-09T09:30:00'), 24 * 60, MSK)).toEqual(msk('2027-02-08T09:30:00'));
  });

  it('визит в 21:45 — за 24 ч это 21:45, без сдвига', () => {
    expect(scheduleReminder(msk('2027-02-09T21:45:00'), 24 * 60, MSK)).toEqual(msk('2027-02-08T21:45:00'));
  });

  it('визит в 10:00 — за 2 ч это 8:00 (тихие часы), сдвиг на 9:00', () => {
    expect(scheduleReminder(msk('2027-02-09T10:00:00'), 120, MSK)).toEqual(msk('2027-02-09T09:00:00'));
  });

  it('визит в 9:00 — за 2 ч это 7:00, сдвиг невозможен, пропуск', () => {
    expect(scheduleReminder(msk('2027-02-09T09:00:00'), 120, MSK)).toBeNull();
  });

  it('за 24 ч попадает на 23:00 — сдвиг на 9:00 следующего дня', () => {
    expect(scheduleReminder(msk('2027-02-09T23:00:00'), 24 * 60, MSK)).toEqual(msk('2027-02-09T09:00:00'));
  });
});
