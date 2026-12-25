import { describe, expect, it } from 'vitest';
import { alertsFromForm, formWith, healthFormStatus, healthProblems, questionsFor, validateAnswers, type HealthAnswers } from './healthForm';

const meta = { filledAt: '2027-02-01T10:00:00+03:00', source: 'doctor' as const, filledBy: 'врач' };

describe('анкета здоровья: только проблемы', () => {
  it('ответы «нет» не выводятся, «да» и «не знаю» выводятся, критичные первыми', () => {
    const form = formWith({ medications: 'L-тироксин', allergy_anesthetic: 'лидокаин' }, meta, ['bleeding']);
    expect(healthProblems(form, 'Ж').map((p) => p.text)).toEqual([
      'Аллергия на анестетик: лидокаин',
      'Уточнить: повышенная кровоточивость',
      'Постоянно принимает: L-тироксин',
    ]);
  });

  it('анкета без проблем даёт пустой список медпредупреждений', () => {
    expect(alertsFromForm(formWith({}, meta), 'М')).toEqual([]);
  });

  it('вопрос о беременности мужчине не задаётся', () => {
    expect(questionsFor('М').some((q) => q.id === 'pregnancy')).toBe(false);
    expect(questionsFor('').some((q) => q.id === 'pregnancy')).toBe(true);
  });
});

describe('статус анкеты', () => {
  it('нет анкеты, устарела, не подтверждена, актуальна', () => {
    expect(healthFormStatus(undefined, '2027-02-08')).toBe('missing');
    expect(healthFormStatus(formWith({}, { ...meta, filledAt: '2026-02-08T10:00:00+03:00' }), '2027-02-08')).toBe('expired');
    expect(healthFormStatus(formWith({}, { ...meta, filledAt: '2026-02-09T10:00:00+03:00' }), '2027-02-08')).toBe('ok');
    expect(healthFormStatus(formWith({}, { ...meta, source: 'patient_online' }), '2027-02-08')).toBe('unconfirmed');
    expect(healthFormStatus(formWith({}, { ...meta, source: 'patient_online', confirmedAt: meta.filledAt }), '2027-02-08')).toBe('ok');
  });
});

describe('проверка заполнения', () => {
  it('нужен ответ на каждый вопрос и уточнение к «да»', () => {
    const answers: HealthAnswers = { ...formWith({}, meta).answers, diabetes: { value: 'yes' } };
    delete answers.asthma;
    expect(validateAnswers(answers, 'М')).toEqual({ diabetes: 'Тип и чем лечится?', asthma: 'Нужен ответ.' });
  });
});
