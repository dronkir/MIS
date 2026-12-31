import { isSigned } from './consents';
import type { Patient } from './types';

/**
 * Каналы связи с пациентом. Один источник для карточки, записи, оформления прихода и отчётов,
 * чтобы экраны не говорили о согласии разное.
 */
export type RemindersState = 'on' | 'revoked' | 'none';

type ContactData = Pick<Patient, 'reminderChannel' | 'documents' | 'markers'>;

export function remindersState(p: Pick<ContactData, 'reminderChannel' | 'documents'>): RemindersState {
  if (p.reminderChannel) return 'on';
  // Подпись остаётся в истории: отозванное согласие и не подписанное — разные разговоры с пациентом.
  return isSigned(p, 'reminders_consent') ? 'revoked' : 'none';
}

export const channelName = (c: Patient['reminderChannel']) => (c === 'max' ? 'MAX' : c === 'sms' ? 'SMS' : undefined);

export function remindersLabel(p: Pick<ContactData, 'reminderChannel' | 'documents'>): string {
  return channelName(p.reminderChannel) ?? (remindersState(p) === 'revoked' ? 'пациент отказался' : 'нет согласия');
}

export const canCall = (p: Pick<ContactData, 'markers'>) => !p.markers.includes('no_calls');

/** Что сказать сотруднику при записи: уйдёт ли напоминание и как быть, если нет. */
export function reminderHint(p: ContactData): string {
  if (p.reminderChannel) return `Перед визитом пациенту уйдёт напоминание: ${channelName(p.reminderChannel)}.`;
  const why = remindersState(p) === 'revoked' ? 'Пациент отказался от напоминаний' : 'Согласия на напоминания нет';
  return canCall(p)
    ? `${why}: сообщение не уйдёт. Попросите записать время, накануне подтвердите звонком.`
    : `${why}, звонить пациент тоже просил не надо. Попросите записать время сейчас: напомнить будет нельзя.`;
}

/** Дыра в данных: ни одного разрешённого способа связаться. */
export const unreachable = (p: ContactData) => !canCall(p) && !p.reminderChannel;
