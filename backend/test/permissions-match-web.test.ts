import { expect, it } from 'vitest';
import { PERMISSIONS } from '../src/modules/auth/permissions';
import { ROLE_LABEL, ROLE_PERMISSIONS } from '../../web/src/domain/permissions';
import { describeApi } from './support/app';

describeApi('Права ролей', (clinic) => {
  it('в БД те же, что в демо веб-клиента', async () => {
    const rows = await clinic.db.selectFrom('role as r').innerJoin('role_permission as p', 'p.role_id', 'r.id').select(['r.code', 'r.name', 'p.permission']).execute();
    const db: Record<string, string[]> = {};
    for (const r of rows) (db[r.code] ??= []).push(r.permission);
    const sorted = (m: Record<string, string[]>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted(db)).toEqual(sorted(ROLE_PERMISSIONS));
    expect(Object.fromEntries(rows.map((r) => [r.code, r.name]))).toEqual(ROLE_LABEL);
  });

  it('в БД нет прав, которых не знает код', async () => {
    const rows = await clinic.db.selectFrom('role_permission').select('permission').distinct().execute();
    expect(rows.map((r) => r.permission).filter((p) => !(PERMISSIONS as readonly string[]).includes(p))).toEqual([]);
  });
});
