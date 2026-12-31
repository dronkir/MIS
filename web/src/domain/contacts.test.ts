import { describe, expect, it } from 'vitest';
import { patients } from '../data/mock/fixtures';
import { isSigned } from './consents';
import { reminderHint, remindersLabel, remindersState, unreachable } from './contacts';

const signed = [{ kind: 'reminders_consent' as const, signedAt: '2027-01-20T10:00:00+03:00', scanAttached: true }];

describe('Каналы связи', () => {
  it('согласие есть, отозвано и не подписано — три разных состояния', () => {
    expect(remindersState({ reminderChannel: 'sms', documents: signed })).toBe('on');
    expect(remindersLabel({ reminderChannel: null, documents: signed })).toBe('пациент отказался');
    expect(remindersLabel({ reminderChannel: null, documents: [] })).toBe('нет согласия');
  });

  it('просил не звонить и не дал согласия: связаться нельзя, об этом говорят при записи', () => {
    const p = { reminderChannel: null, documents: [], markers: ['no_calls' as const] };
    expect(unreachable(p)).toBe(true);
    expect(reminderHint(p)).toContain('напомнить будет нельзя');
    expect(reminderHint({ ...p, markers: [] })).toContain('подтвердите звонком');
  });

  it('на стенде канал сообщений включён только у подписавших согласие и с телефоном', () => {
    const wrong = patients.filter((p) => p.reminderChannel && (!isSigned(p, 'reminders_consent') || !p.phone));
    expect(wrong.map((p) => p.id)).toEqual([]);
  });
});
