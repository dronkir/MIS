/**
 * Анкета здоровья пациента (сведения о здоровье — спецкатегория ПДн, 152-ФЗ ст. 10; врачебная тайна, 323-ФЗ ст. 13).
 *
 * Кто заполняет: пациент онлайн по ссылке из SMS/Telegram до визита или врач вместе с пациентом на приёме.
 * Ассистент и администратор анкету не вносят (решение 21.12). Администратор видит только статус.
 *
 * Главный принцип экрана: врачу показываются только проблемы — ответы «да» и «не знаю».
 * Ответ «нет» не выводится, полная анкета открывается отдельно. Отсутствие проблем и отсутствие
 * анкеты выглядят по-разному: «проблем нет» можно утверждать только по свежей подтверждённой анкете.
 */
import type { Iso } from './types';

export type HealthAnswerValue = 'yes' | 'no' | 'unknown';

export type HealthQuestionId =
  | 'allergy_anesthetic'
  | 'allergy_drugs'
  | 'allergy_other'
  | 'hypertension'
  | 'heart'
  | 'stroke_infarct'
  | 'anticoagulants'
  | 'bleeding'
  | 'diabetes'
  | 'thyroid'
  | 'asthma'
  | 'epilepsy'
  | 'bisphosphonates'
  | 'infections'
  | 'pregnancy'
  | 'medications'
  | 'other';

export interface HealthQuestion {
  id: HealthQuestionId;
  group: string;
  /** Вопрос так, как его читает пациент. */
  text: string;
  /** Короткая формулировка проблемы для баннера врача. */
  short: string;
  /**
   * critical — меняет тактику прямо в кресле (анестезия, кровотечение, неотложное состояние);
   * warn — врач должен знать, но приём обычно не меняется.
   */
  severity: 'critical' | 'warn';
  /** Что уточнить при ответе «да». Если задано, без уточнения анкету не сохранить. */
  detail?: string;
  /** Спрашивать только при поле «Ж» или не указанном поле. */
  femaleOnly?: boolean;
}

export const HEALTH_QUESTIONS: HealthQuestion[] = [
  { id: 'allergy_anesthetic', group: 'Аллергия', text: 'Была ли аллергия или плохая реакция на обезболивание у стоматолога (лидокаин, артикаин, новокаин)?', short: 'Аллергия на анестетик', severity: 'critical', detail: 'На какой препарат и какая была реакция?' },
  { id: 'allergy_drugs', group: 'Аллергия', text: 'Есть ли аллергия на лекарства (антибиотики, обезболивающие, йод)?', short: 'Аллергия на лекарства', severity: 'critical', detail: 'На какие?' },
  { id: 'allergy_other', group: 'Аллергия', text: 'Есть ли аллергия на латекс, металлы или пищевые продукты?', short: 'Аллергия на латекс/металлы/продукты', severity: 'warn', detail: 'На что?' },
  { id: 'hypertension', group: 'Сердце и сосуды', text: 'Бывает ли повышенное артериальное давление?', short: 'Гипертония', severity: 'critical' },
  { id: 'heart', group: 'Сердце и сосуды', text: 'Есть ли болезни сердца (ишемия, порок, аритмия, кардиостимулятор)?', short: 'Болезнь сердца', severity: 'critical', detail: 'Какая?' },
  { id: 'stroke_infarct', group: 'Сердце и сосуды', text: 'Были ли инфаркт или инсульт за последние 6 месяцев?', short: 'Инфаркт/инсульт < 6 мес.', severity: 'critical', detail: 'Когда?' },
  { id: 'anticoagulants', group: 'Кровь', text: 'Принимаете ли препараты, разжижающие кровь (варфарин, аспирин, ксарелто, эликвис)?', short: 'Принимает антикоагулянты', severity: 'critical', detail: 'Какой препарат?' },
  { id: 'bleeding', group: 'Кровь', text: 'Долго ли останавливается кровь после порезов или удаления зуба?', short: 'Повышенная кровоточивость', severity: 'critical' },
  { id: 'diabetes', group: 'Эндокринная система', text: 'Есть ли сахарный диабет?', short: 'Сахарный диабет', severity: 'critical', detail: 'Тип и чем лечится?' },
  { id: 'thyroid', group: 'Эндокринная система', text: 'Есть ли болезни щитовидной железы?', short: 'Болезнь щитовидной железы', severity: 'warn' },
  { id: 'asthma', group: 'Дыхание и нервная система', text: 'Есть ли бронхиальная астма?', short: 'Бронхиальная астма', severity: 'critical' },
  { id: 'epilepsy', group: 'Дыхание и нервная система', text: 'Бывают ли эпилепсия, судороги или обмороки?', short: 'Эпилепсия/обмороки', severity: 'critical' },
  { id: 'bisphosphonates', group: 'Кости и онкология', text: 'Принимали ли препараты от остеопороза или онкологии (бисфосфонаты), было ли облучение головы и шеи?', short: 'Бисфосфонаты/облучение', severity: 'critical', detail: 'Что и когда?' },
  { id: 'infections', group: 'Инфекции', text: 'Есть ли гепатит B или C, ВИЧ, туберкулёз?', short: 'Инфекционное заболевание', severity: 'warn', detail: 'Какое?' },
  { id: 'pregnancy', group: 'Беременность', text: 'Вы беременны или кормите грудью?', short: 'Беременность/ГВ', severity: 'critical', detail: 'Срок беременности или ГВ?', femaleOnly: true },
  { id: 'medications', group: 'Прочее', text: 'Принимаете ли лекарства постоянно?', short: 'Постоянно принимает', severity: 'warn', detail: 'Какие?' },
  { id: 'other', group: 'Прочее', text: 'Есть ли другие заболевания или операции, о которых должен знать врач?', short: 'Другое', severity: 'warn', detail: 'Что именно?' },
];

export interface HealthAnswer {
  value: HealthAnswerValue;
  detail?: string;
}

export type HealthAnswers = Partial<Record<HealthQuestionId, HealthAnswer>>;

export interface HealthForm {
  /** Каждое заполнение — новая версия. Врач подтверждает ту, которую видел. */
  version: number;
  answers: HealthAnswers;
  filledAt: Iso;
  /** patient_online — пациент по ссылке; doctor — врач вместе с пациентом на приёме. */
  source: 'patient_online' | 'doctor';
  /** Кто внёс: для врача — ФИО, для онлайн — «пациент». */
  filledBy: string;
  /** Онлайн-ответы пациента врач подтверждает на приёме: до этого они «со слов, не проверены». */
  confirmedAt?: Iso;
  confirmedBy?: string;
}

export type HealthFormStatus = 'missing' | 'expired' | 'unconfirmed' | 'ok';

/** Срок актуальности анкеты. Ответы старше года врач перепроверяет с пациентом. */
export const HEALTH_FORM_VALID_MONTHS = 12;

export interface HealthProblem {
  id: HealthQuestionId;
  /** Готовая строка для баннера: «Аллергия на анестетик: лидокаин». */
  text: string;
  severity: 'critical' | 'warn';
  /** Пациент ответил «не знаю»: врачу нужно уточнить, это не подтверждённая проблема. */
  unsure: boolean;
}

export function questionsFor(sex: 'М' | 'Ж' | ''): HealthQuestion[] {
  return HEALTH_QUESTIONS.filter((q) => !q.femaleOnly || sex !== 'М');
}

/** Только проблемы: «да» и «не знаю». Сначала критичные, внутри — в порядке анкеты. */
export function healthProblems(form: HealthForm | undefined, sex: 'М' | 'Ж' | '' = ''): HealthProblem[] {
  if (!form) return [];
  const list: HealthProblem[] = [];
  for (const q of questionsFor(sex)) {
    const a = form.answers[q.id];
    if (!a || a.value === 'no') continue;
    const detail = a.detail?.trim();
    list.push({
      id: q.id,
      text: a.value === 'unknown' ? `Уточнить: ${q.short.toLowerCase()}` : detail ? `${q.short}: ${detail}` : q.short,
      severity: q.severity,
      unsure: a.value === 'unknown',
    });
  }
  return list.sort((x, y) => Number(y.severity === 'critical') - Number(x.severity === 'critical'));
}

/** Строки медпредупреждения для баннеров и маркера «!» в расписании. */
export function alertsFromForm(form: HealthForm | undefined, sex: 'М' | 'Ж' | '' = ''): string[] {
  return healthProblems(form, sex).map((p) => p.text);
}

function monthsBetween(fromIso: Iso, toDate: string): number {
  const [fy, fm, fd] = fromIso.slice(0, 10).split('-').map(Number);
  const [ty, tm, td] = toDate.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
}

export function healthFormStatus(form: HealthForm | undefined, today: string): HealthFormStatus {
  if (!form) return 'missing';
  if (monthsBetween(form.filledAt, today) >= HEALTH_FORM_VALID_MONTHS) return 'expired';
  if (form.source === 'patient_online' && !form.confirmedAt) return 'unconfirmed';
  return 'ok';
}

export const HEALTH_STATUS_TEXT: Record<HealthFormStatus, string> = {
  missing: 'Анкета здоровья не заполнена',
  expired: 'Анкета здоровья устарела (старше 12 месяцев)',
  unconfirmed: 'Анкета заполнена пациентом онлайн, врач ещё не подтвердил',
  ok: 'Анкета здоровья актуальна',
};

/** Ошибки заполнения: на каждый вопрос нужен ответ, а на «да» с уточнением — само уточнение. */
export function validateAnswers(answers: HealthAnswers, sex: 'М' | 'Ж' | ''): Partial<Record<HealthQuestionId, string>> {
  const errors: Partial<Record<HealthQuestionId, string>> = {};
  for (const q of questionsFor(sex)) {
    const a = answers[q.id];
    if (!a) errors[q.id] = 'Нужен ответ.';
    else if (a.value === 'yes' && q.detail && !a.detail?.trim()) errors[q.id] = q.detail;
  }
  return errors;
}

/** Конструктор для демо-данных: перечисленные вопросы — «да» с уточнением, остальные — «нет». */
export function formWith(
  yes: Partial<Record<HealthQuestionId, string | true>>,
  meta: Omit<HealthForm, 'answers' | 'version'>,
  unknown: HealthQuestionId[] = [],
): HealthForm {
  const answers: HealthAnswers = {};
  for (const q of HEALTH_QUESTIONS) {
    const y = yes[q.id];
    if (y !== undefined) answers[q.id] = { value: 'yes', detail: y === true ? undefined : y };
    else if (unknown.includes(q.id)) answers[q.id] = { value: 'unknown' };
    else answers[q.id] = { value: 'no' };
  }
  return { version: 1, answers, ...meta };
}

/**
 * Серверное правило: после сохранения анкеты пересчитываются медпредупреждения пациента
 * и документ «Анкета здоровья» (его дату видит администратор без доступа к ответам).
 */
export function syncHealthForm(p: {
  sex: 'М' | 'Ж' | '';
  healthForm?: HealthForm;
  medicalAlerts: string[];
  doctorAlerts: { text: string }[];
  documents: { kind: string; signedAt?: Iso; signedBy?: string; scanAttached: boolean }[];
}): void {
  // Слова врача анкета не затирает.
  p.medicalAlerts = [...new Set([...alertsFromForm(p.healthForm, p.sex), ...p.doctorAlerts.map((a) => a.text)])];
  if (!p.healthForm) return;
  let doc = p.documents.find((d) => d.kind === 'health_form');
  if (!doc) {
    doc = { kind: 'health_form', scanAttached: false };
    p.documents.push(doc);
  }
  doc.signedAt = p.healthForm.filledAt;
  doc.signedBy = p.healthForm.source === 'patient_online' ? 'пациент онлайн' : p.healthForm.filledBy;
}
