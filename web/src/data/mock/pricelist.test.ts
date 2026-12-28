import { beforeEach, describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { ServiceInput } from '../../domain/pricelist';
import { parsePricelist, pricelistSheet } from '../../domain/pricelistFile';
import type { RoleCode } from '../../domain/types';
import { readSheet } from '../spreadsheet';
import { xlsxBytes } from '../xlsx';
import { DEMO_TODAY } from './fixtures';
import { mockApi as api, setMockViewer } from './mockApi';

/** Те же правила проверяет backend/test/api/pricelist.test.ts: демо и сервер обязаны вести себя одинаково. */
const as = (role: RoleCode) => setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role], doctorId: 'd-orlova' });
let n = 0;
const input = (p: Partial<ServiceInput> = {}): ServiceInput => ({ code: `Н-${++n}`, name: `Новая услуга ${n}`, categoryId: 'cat-1', durationMin: 30, idsKind: 'therapy', consultation: false, includes: [], ...p });
const card = async (id: string) => (await api.pricelist()).services.find((x) => x.id === id)!;
const offered = async (id: string) => (await api.directory()).services.find((x) => x.id === id);
const load = (rows: Parameters<typeof api.importPricelist>[0]['rows'], dryRun = false) => api.importPricelist({ rows, pricesFrom: DEMO_TODAY, dryRun });

describe('Прейскурант (ПРС)', () => {
  beforeEach(() => as('manager'));

  it('раздел открыт только управляющей', async () => {
    for (const role of ['admin', 'operator', 'doctor', 'assistant'] as const) {
      as(role);
      await expect(api.pricelist()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      await expect(api.createService(input())).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }
  });

  it('черновик → цена → включение → архив; в записи и плане только действующие', async () => {
    const { id } = await api.createService(input());
    expect(await card(id)).toMatchObject({ state: 'draft', missing: ['действующая цена'] });
    expect(await offered(id)).toBeUndefined();
    await expect(api.activateServices([id])).rejects.toMatchObject({ code: 'INCOMPLETE' });
    await api.setServicePrice(id, 500_000, DEMO_TODAY);
    await api.activateServices([id]);
    expect(await offered(id)).toMatchObject({ priceKop: 500_000, archived: false });
    await api.archiveService(id);
    expect(await offered(id)).toMatchObject({ archived: true });
    as('doctor');
    await expect(api.addPlanItem('plan-12', '', id, '36')).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('будущая цена не действует сегодня и отменяется, прошлую не назначить', async () => {
    await api.setServicePrice('k-05', 990_000, '2027-03-01');
    expect((await offered('k-05'))!.priceKop).toBe(550_000);
    expect((await card('k-05')).prices[0]).toMatchObject({ from: '2027-03-01', priceKop: 990_000, who: 'manager' });
    await api.cancelServicePrice('k-05', '2027-03-01');
    expect((await card('k-05')).prices).toHaveLength(1);
    await expect(api.setServicePrice('k-05', 1, '2027-02-07')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.cancelServicePrice('k-05', '2027-01-01')).rejects.toMatchObject({ code: 'PRICE_IN_FORCE' });
  });

  it('чужая правка не теряется, занятый код не проходит', async () => {
    const { id } = await api.createService(input());
    const s = await card(id);
    await api.updateService(id, s.version, { ...input(), code: s.code, name: s.name, summary: 'раз' });
    await expect(api.updateService(id, s.version, input())).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(api.createService(input({ code: s.code }))).rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('ошибка в файле ничего не меняет, предпросмотр тоже', async () => {
    const before = await api.pricelist();
    const rows = [{ row: 2, name: 'Из файла', category: 'Из файла' }, { row: 3, name: 'Без раздела' }];
    expect((await load(rows, true)).rows.map((r) => r.action)).toEqual(['create', 'error']);
    await expect(load(rows)).rejects.toMatchObject({ code: 'IMPORT_ERRORS' });
    expect(await api.pricelist()).toEqual(before);
  });

  it('скачанный прейскурант загружается обратно без изменений', async () => {
    const view = await api.pricelist();
    const bytes = xlsxBytes(pricelistSheet(view.services, view.categories, '08.02.2027'));
    const parsed = parsePricelist(await readSheet(new File([bytes], 'Прейскурант.xlsx')));
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows).toHaveLength(view.services.filter((s) => s.state !== 'archived').length);
    const r = await load(parsed.rows, true);
    expect(r.rows.filter((x) => x.action !== 'same')).toEqual([]);
  });

  it('в прейскуранте только услуги из файла клиники, у всех 60 минут; условная цена помечена, пока её не заменят', async () => {
    const { services } = await api.directory();
    const fromFile = services.filter((x) => x.id.startsWith('k-'));
    expect(fromFile).toHaveLength(40);
    expect(services.some((x) => x.id.startsWith('s-'))).toBe(false);
    expect((await card('k-20')).warnings).toContain('цена условная');
    await api.setServicePrice('k-20', 2_000_000, DEMO_TODAY);
    expect((await card('k-20')).warnings).not.toContain('цена условная');
  });

  it('новая причина и источник сразу видны на экранах записи, последний источник не выключить', async () => {
    await api.addCancelReason({ name: 'Переезд', forCancel: true, forReschedule: false });
    await api.addLeadSource('Рекомендация');
    const d = await api.directory();
    expect(d.cancelReasons.slice(-2)).toEqual(['Переезд', 'Другое']);
    expect(d.rescheduleReasons).not.toContain('Переезд');
    expect(d.leadSources).toContain('Рекомендация');
    const { leadSources } = await api.pricelist();
    for (const x of leadSources.slice(1)) await api.setLeadSourceActive(x.id, false);
    await expect(api.setLeadSourceActive(leadSources[0].id, false)).rejects.toMatchObject({ code: 'LAST_VALUE' });
    for (const x of leadSources) await api.setLeadSourceActive(x.id, true);
  });
});
