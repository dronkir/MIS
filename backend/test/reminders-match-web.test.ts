import { expect, it } from 'vitest';
import { reminderSettings } from '../../web/src/data/mock/fixtures';
import * as web from '../../web/src/domain/sms';
import { DEFAULTS, renderTemplate, RULE_CODES, RULES, TEMPLATE_VARS } from '../src/modules/notifications/reminder-rules';

it('правила, шаблоны и подстановки те же, что в демо', () => {
  expect(reminderSettings.rules).toEqual(RULE_CODES.map((code) => ({ code, name: RULES[code].name, hint: RULES[code].hint, unit: RULES[code].unit, ...DEFAULTS.rules[code] })));
  expect([reminderSettings.quietFrom, reminderSettings.quietTo]).toEqual([DEFAULTS.quietFrom, DEFAULTS.quietTo]);
  const values = { '{имя}': 'Елена', '{дата}': '08.02', '{время}': '11:00', '{врач}': 'Орлова Т. А.', '{адрес}': 'Москва' };
  for (const code of RULE_CODES) expect(renderTemplate(DEFAULTS.rules[code].template, values)).toBe(web.renderTemplate(DEFAULTS.rules[code].template, values));
  expect(TEMPLATE_VARS).toEqual(web.TEMPLATE_VARS);
  expect(web.RULE_MAX).toEqual(Object.fromEntries(RULE_CODES.map((c) => [c, RULES[c].max])));
});
