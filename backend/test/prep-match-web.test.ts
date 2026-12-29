import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/arrival';
import * as webApp from '../../web/src/domain/app';
import { HEALTH_FORM_VALID_MONTHS } from '../../web/src/domain/healthForm';
import * as api from '../src/modules/cabinet/prep.rules';

it('чего не хватает для договора, сервер и вёрстка решают одинаково', () => {
  const full = { passport: '45 00 000003', passportIssued: 'ГУВД', address: 'Москва', email: 'a@b.ru', inn: '123456789012', sex: 'Ж', repName: 'Иванова', repDoc: '45 00 000004' };
  const bad = { email: 'a@b', inn: '12' } as Record<string, string>;
  for (const minor of [false, true]) {
    for (const k of api.CONTRACT_FIELDS) {
      for (const value of ['', ' ', bad[k] ?? full[k]]) {
        const form = { ...full, [k]: value };
        expect(api.contractErrors(form, minor), `${k} «${value}» ${minor}`).toEqual(web.contractErrors(form, minor));
      }
    }
  }
  const empty = Object.fromEntries(api.CONTRACT_FIELDS.map((k) => [k, ''])) as api.ContractForm;
  for (const a of [{ firstVisit: true, adminDocsReady: true }, { firstVisit: false, adminDocsReady: false }, { firstVisit: false, adminDocsReady: true }]) {
    expect(api.missingFields(empty, true, a).length > 0).toBe(web.needsArrivalForm(a));
  }
  for (const data of [{}, { passport: '1' }, { passport: '1', passportIssued: ' ' }, { passport: '1', passportIssued: '2' }, { repName: 'И' }, { repName: 'И', repDoc: '1' }]) expect(api.changeErrors(data)).toEqual(webApp.changeErrors(data));
  expect(api.SECRET_FIELDS).toEqual(webApp.SECRET_FIELDS);
  for (const v of ['', '45', '45 00 000003', '123456789012']) expect(api.hideNumber(v)).toBe(webApp.hideNumber(v));
  expect(api.HEALTH_FORM_VALID_MONTHS).toBe(HEALTH_FORM_VALID_MONTHS);
});
