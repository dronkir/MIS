import { expect, it } from 'vitest';
import { alertsFrom, HEALTH_QUESTIONS } from '../src/modules/patients/health-questions';
import * as web from '../../web/src/domain/healthForm';

it('вопросы анкеты здоровья те же, что в веб-клиенте', () => {
  expect(HEALTH_QUESTIONS).toEqual(web.HEALTH_QUESTIONS);
});

it('предупреждения из анкеты формулируются так же, как в веб-клиенте', () => {
  const form = web.formWith({ allergy_drugs: 'пенициллин', thyroid: true }, { filledAt: '', source: 'doctor', filledBy: '' }, ['heart']);
  expect(alertsFrom(form.answers as Parameters<typeof alertsFrom>[0])).toEqual(web.alertsFromForm(form));
});
