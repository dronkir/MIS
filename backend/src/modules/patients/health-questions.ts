export type HealthAnswerValue = 'yes' | 'no' | 'unknown';
export interface HealthAnswer {
  value: HealthAnswerValue;
  detail?: string;
}
export type HealthAnswers = Record<string, HealthAnswer>;
export type Sex = 'М' | 'Ж' | '';

export interface HealthQuestion {
  id: string;
  group: string;
  /** Вопрос так, как его читает пациент. */
  text: string;
  /** Формулировка проблемы для баннера врача. */
  short: string;
  severity: 'critical' | 'warn';
  /** Что уточнить при «да»: без уточнения анкету не сохранить. */
  detail?: string;
  /** Спрашивать, если пол «Ж» или не указан. */
  femaleOnly?: boolean;
}

/** Меняется вместе со списком вопросов: по ней видно, на какую редакцию отвечал пациент. */
export const QUESTIONS_VERSION = 1;

/** Совпадает с web/src/domain/healthForm.ts (проверяет test/health-questions-match-web.test.ts). */
export const HEALTH_QUESTIONS: readonly HealthQuestion[] = [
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

export const DETAIL_MAX = 500;
const questionsFor = (sex: Sex) => HEALTH_QUESTIONS.filter((q) => !q.femaleOnly || sex !== 'М');

/** Проверяет анкету и оставляет только ответы на вопросы, которые этому пациенту задают. */
export function checkAnswers(raw: Record<string, unknown>, sex: Sex): { answers: HealthAnswers; errors: Record<string, string> } {
  const answers: HealthAnswers = {};
  const errors: Record<string, string> = {};
  for (const q of questionsFor(sex)) {
    const a = raw[q.id] as Partial<HealthAnswer> | null | undefined;
    const value = a?.value;
    const detail = typeof a?.detail === 'string' ? a.detail.trim() : '';
    if (value !== 'yes' && value !== 'no' && value !== 'unknown') errors[q.id] = 'Нужен ответ.';
    else if (value === 'yes' && q.detail && !detail) errors[q.id] = q.detail;
    else if (detail.length > DETAIL_MAX) errors[q.id] = `Уточнение: не больше ${DETAIL_MAX} знаков.`;
    else answers[q.id] = detail ? { value, detail } : { value };
  }
  return { answers, errors };
}

/** Строки предупреждений: «да» и «не знаю», сначала критичные. */
export function alertsFrom(answers: HealthAnswers): string[] {
  const line = (q: HealthQuestion) => {
    const a = answers[q.id];
    if (!a || a.value === 'no') return [];
    if (a.value === 'unknown') return [`Уточнить: ${q.short.toLowerCase()}`];
    return [a.detail ? `${q.short}: ${a.detail}` : q.short];
  };
  const by = (severity: HealthQuestion['severity']) => HEALTH_QUESTIONS.filter((q) => q.severity === severity).flatMap(line);
  return [...by('critical'), ...by('warn')];
}
