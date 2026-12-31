import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { clinicToday } from '../../src/common/text';
import { DirectoriesService } from '../../src/modules/pricelist/directories.service';
import { PricelistService } from '../../src/modules/pricelist/pricelist.service';
import { type Client, describeApi, type TestPerson } from '../support/app';

/** Сценарии повторяют web/src/data/mock/pricelist.test.ts: демо и сервер обязаны вести себя одинаково. */
describeApi('Прейскурант и справочники (ПРС, АДМ-02)', (clinic) => {
  let manager: Client & { person: TestPerson };
  let doctor: Client;
  let categoryId: string;
  let today: string;
  let n = 0;
  const day = (offset: number) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    manager = await clinic.as('manager', 'Громова');
    doctor = await clinic.as('doctor', 'Орлова');
    today = await clinic.db.transaction().execute((trx) => clinicToday(trx, clinic.clinicId));
    categoryId = (await manager.post('/service-categories', { name: 'Кариес', direction: 'therapy' })).body.id;
  });

  const input = (p: object = {}) => ({ name: `Услуга ${++n}`, categoryId, consultation: false, includes: [], ...p });
  const full = (p: object = {}) => input({ code: `Т-${n + 1}`, durationMin: 60, idsKind: 'therapy', ...p });
  const card = async (id: string) => (await manager.get('/services')).body.find((s: { id: string }) => s.id === id);
  const offered = async (id: string) => (await doctor.get('/directories/services')).body.find((s: { id: string }) => s.id === id);
  const price = (id: string, priceKop: number, from = today) => manager.post(`/services/${id}/prices`, { priceKop, from });
  const active = async (p: object = {}, priceKop = 550_000) => {
    const { id } = (await manager.post('/services', full(p))).body;
    await price(id, priceKop);
    expect((await manager.post('/services/activate', { ids: [id] })).status).toBe(204);
    return id as string;
  };
  const lastLog = () => clinic.db.selectFrom('audit_log').selectAll().orderBy('id', 'desc').executeTakeFirstOrThrow();

  it.each(['admin', 'operator', 'doctor', 'assistant'] as const)('%s не видит черновики и ничего не меняет', async (role) => {
    const c = await clinic.as(role);
    const id = await active();
    const replies = await Promise.all([
      c.get('/services'),
      c.post('/services', full()),
      c.patch(`/services/${id}`, { ...full(), version: 1 }),
      c.post('/services/activate', { ids: [id] }),
      c.post(`/services/${id}/archive`),
      c.post(`/services/${id}/prices`, { priceKop: 1, from: today }),
      c.send('DELETE', `/services/${id}/prices/${day(1)}`),
      c.post('/services/import', { rows: [{ row: 2, name: 'x' }], pricesFrom: today, dryRun: true }),
      c.get('/service-categories'),
      c.post('/service-categories', { name: 'x' }),
      c.patch(`/service-categories/${categoryId}`, { name: 'x' }),
      c.post('/directories/cancel-reasons', { name: 'x', forCancel: true, forReschedule: true }),
      c.patch(`/directories/cancel-reasons/${id}`, { active: false }),
      c.post('/directories/waitlist-task-types', { name: 'x' }),
      c.patch(`/directories/waitlist-task-types/${id}`, { active: false }),
      c.post('/directories/waitlist-remove-reasons', { name: 'x' }),
      c.patch(`/directories/waitlist-remove-reasons/${id}`, { active: false }),
      c.post('/directories/lead-sources', { name: 'x' }),
      c.patch(`/directories/lead-sources/${id}`, { active: false }),
      c.post('/directories/icd10/import', { rows: [{ code: 'K02.1', name: 'x' }] }),
    ]);
    expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
    for (const path of ['services', 'icd10', 'cancel-reasons', 'lead-sources', 'waitlist-task-types', 'waitlist-remove-reasons']) expect((await c.get(`/directories/${path}`)).status).toBe(200);
  });

  it('без входа справочники закрыты', async () => {
    for (const path of ['services', 'icd10', 'cancel-reasons', 'lead-sources', 'waitlist-task-types', 'waitlist-remove-reasons']) expect((await clinic.anonymous().get(`/directories/${path}`)).status).toBe(401);
  });

  describe('черновик и включение', () => {
    it('незаполненная услуга хранится черновиком, не предлагается врачу и не включается', async () => {
      const { id } = (await manager.post('/services', input())).body;
      expect(await card(id)).toMatchObject({ state: 'draft', missing: ['код', 'действующая цена', 'длительность', 'вид вмешательства'], warnings: ['нет кода НМУ', 'не заполнен состав'] });
      expect(await offered(id)).toBeUndefined();
      const r = await manager.post('/services/activate', { ids: [id] });
      expect(r).toMatchObject({ status: 409, body: { code: 'INCOMPLETE' } });
      expect(r.body.detail).toContain('действующая цена');
    });

    it('одна незаполненная услуга отменяет включение всех', async () => {
      const good = (await manager.post('/services', full())).body.id;
      await price(good, 100);
      const bad = (await manager.post('/services', full())).body.id;
      expect((await manager.post('/services/activate', { ids: [good, bad] })).body.code).toBe('INCOMPLETE');
      expect((await card(good)).state).toBe('draft');
    });

    it('цены только с будущей даты для включения мало', async () => {
      const { id } = (await manager.post('/services', full())).body;
      await price(id, 100, day(5));
      expect((await manager.post('/services/activate', { ids: [id] })).body.code).toBe('INCOMPLETE');
    });

    it('у действующей услуги нельзя очистить обязательное поле', async () => {
      const id = await active();
      const s = await card(id);
      const r = await manager.patch(`/services/${id}`, { ...s, durationMin: undefined });
      expect(r.body).toMatchObject({ code: 'INCOMPLETE', detail: expect.stringContaining('длительность') });
    });

    it('архивная услуга остаётся в справочнике для старых планов, вернуть её можно', async () => {
      const id = await active();
      expect((await manager.post(`/services/${id}/archive`)).status).toBe(204);
      expect(await offered(id)).toMatchObject({ archived: true });
      expect((await price(id, 1)).body.code).toBe('ARCHIVED');
      expect((await manager.post('/services/activate', { ids: [id] })).status).toBe(204);
      expect(await offered(id)).toMatchObject({ archived: false });
    });

    it('вернуть из архива нельзя, если название уже занято', async () => {
      const id = await active({ name: 'Двойник' });
      await manager.post(`/services/${id}/archive`);
      await active({ name: 'двойник' });
      expect((await manager.post('/services/activate', { ids: [id] })).body.code).toBe('DUPLICATE');
    });
  });

  describe('карточка', () => {
    it('состав сохраняется по порядку, пустые строки убираются, код НМУ принимает русские буквы', async () => {
      const id = await active({ includes: ['Анестезия', '  ', 'Пломба  световая'], nmuCode: 'а16.07.002', specialty: 'Терапевт' });
      expect(await offered(id)).toMatchObject({ includes: ['Анестезия', 'Пломба световая'], specialty: 'терапевт', category: 'Кариес' });
      expect((await card(id)).nmuCode).toBe('A16.07.002');
      const s = await card(id);
      await manager.patch(`/services/${id}`, { ...s, includes: ['Пломба световая', 'Анестезия'] });
      expect((await card(id)).includes).toEqual(['Пломба световая', 'Анестезия']);
      expect((await lastLog()).summary).toContain('изменено: состав');
    });

    it('два сотрудника правят одну услугу: второй узнаёт об этом', async () => {
      const id = await active();
      const s = await card(id);
      expect((await manager.patch(`/services/${id}`, { ...s, summary: 'раз' })).status).toBe(204);
      expect((await manager.patch(`/services/${id}`, { ...s, summary: 'два' })).body.code).toBe('VERSION_CONFLICT');
      expect((await card(id)).summary).toBe('раз');
    });

    it('код и название уникальны без учёта регистра, код архивной занят', async () => {
      const id = await active({ code: 'К-900', name: 'Единственная' });
      expect((await manager.post('/services', full({ code: 'к-900' }))).body.code).toBe('DUPLICATE');
      expect((await manager.post('/services', full({ name: 'ЕДИНСТВЕННАЯ' }))).body.code).toBe('DUPLICATE');
      await manager.post(`/services/${id}/archive`);
      expect((await manager.post('/services', full({ code: 'К-900' }))).body.detail).toContain('в архиве');
    });

    it.each([
      [{ name: ' ' }, 'Укажите название услуги.'],
      [{ nmuCode: 'X1' }, 'Код НМУ'],
      [{ durationMin: 500 }, 'Длительность'],
      [{ idsKind: 'magic' }, 'Выберите вид'],
      [{ specialty: 'астролог' }, 'специализацию'],
      [{ categoryId: '00000000-0000-4000-8000-000000000000' }, 'Выберите раздел'],
    ])('отклоняет %j', async (bad, text) => {
      const r = await manager.post('/services', full(bad));
      expect(r).toMatchObject({ status: 422, body: { code: 'VALIDATION', detail: expect.stringContaining(text) } });
    });

    it('услуга чужой клиники не видна и не меняется', async () => {
      const other = await clinic.db.insertInto('clinic').values({ name: 'Чужая', legal_name: 'ООО', inn: '1', address: 'x' }).returning('id').executeTakeFirstOrThrow();
      const cat = await clinic.db.insertInto('service_category').values({ clinic_id: other.id, name: 'Кариес' }).returning('id').executeTakeFirstOrThrow();
      const s = await clinic.db.insertInto('service').values({ clinic_id: other.id, category_id: cat.id, name: 'Чужая услуга' }).returning('id').executeTakeFirstOrThrow();
      expect(await card(s.id)).toBeUndefined();
      expect((await price(s.id, 1)).status).toBe(404);
      expect((await manager.post(`/services/${s.id}/archive`)).status).toBe(404);
      expect((await manager.patch(`/service-categories/${cat.id}`, { name: 'Моя' })).status).toBe(404);
      expect((await manager.post('/services', full({ categoryId: cat.id }))).status).toBe(422);
    });
  });

  describe('цены с даты (ПРС-02)', () => {
    it('будущая цена не действует сегодня, видна в истории с автором, отменяется', async () => {
      const id = await active({}, 550_000);
      await price(id, 600_000, day(10));
      expect((await offered(id)).priceKop).toBe(550_000);
      expect((await card(id)).prices).toEqual([
        { from: day(10), priceKop: 600_000, who: 'Громова Т.' },
        { from: today, priceKop: 550_000, who: 'Громова Т.' },
      ]);
      expect((await manager.send('DELETE', `/services/${id}/prices/${day(10)}`)).status).toBe(204);
      expect((await card(id)).prices).toHaveLength(1);
      expect((await lastLog()).diff).toEqual({ [day(10)]: [600_000, null] });
    });

    it('задним числом цену не назначить, действующую не отменить', async () => {
      const id = await active();
      expect((await price(id, 1, day(-1))).body.detail).toContain('задним числом');
      expect((await manager.send('DELETE', `/services/${id}/prices/${today}`)).body.code).toBe('PRICE_IN_FORCE');
      expect((await price(id, 1, '2027-02-30')).status).toBe(422);
      expect((await price(id, 1.5)).status).toBe(422);
      expect((await price(id, -1)).status).toBe(422);
    });

    it('прошедшую цену не переписать даже в обход сервера', async () => {
      const id = await active();
      await clinic.db.insertInto('service_price').values({ service_id: id, price_kop: 100, valid_from: day(-30) }).execute();
      await expect(clinic.db.updateTable('service_price').set({ price_kop: 1 }).where('service_id', '=', id).where('valid_from', '=', day(-30)).execute()).rejects.toThrow(/immutable/);
    });

    it('снимок для других блоков: цена на дату, порядок запроса, отказ черновику и архиву', async () => {
      const pricelist = clinic.app.get(PricelistService);
      const a = await active({ includes: ['Осмотр'] }, 100);
      const b = await active({}, 200);
      await price(a, 150, day(3));
      const quote = (ids: string[], date?: string) => clinic.db.transaction().execute((trx) => pricelist.quote(trx, clinic.clinicId, ids, date));
      expect(await quote([b, a, b])).toMatchObject([{ priceKop: 200 }, { priceKop: 100, includes: ['Осмотр'], minutes: 60, idsKind: 'therapy' }, { priceKop: 200 }]);
      expect((await quote([a], day(3)))[0]!.priceKop).toBe(150);
      await manager.post(`/services/${a}/archive`);
      await expect(quote([a])).rejects.toThrow('Услуги нет в действующем прейскуранте');
    });
  });

  describe('импорт (ПРС-03)', () => {
    const load = (rows: object[], dryRun = false, pricesFrom = today) => manager.post('/services/import', { rows, pricesFrom, dryRun });
    const count = async () => Number((await clinic.db.selectFrom('service').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n);

    it('предпросмотр ничего не сохраняет и не пишет в журнал', async () => {
      const before = [await count(), (await lastLog()).id];
      const r = await load([{ row: 2, name: 'Пробная', category: 'Новый раздел' }], true);
      expect(r).toMatchObject({ status: 200, body: { newCategories: ['Новый раздел'], rows: [{ row: 2, action: 'create' }] } });
      expect([await count(), (await lastLog()).id]).toEqual(before);
    });

    it('файл клиники без цен и кодов становится черновиками, повтор ничего не меняет', async () => {
      const rows = [
        { row: 2, category: 'Каппы', name: 'Каппа «под ключ»', summary: 'Оттиски, каппа', includes: ['Оттиски', 'Каппа'] },
        { row: 3, category: 'каппы', name: 'Каппа для отбеливания' },
      ];
      const r = await load(rows);
      expect(r.body.newCategories).toEqual(['Каппы']);
      expect(r.body.rows[0]).toMatchObject({ action: 'create', notes: ['черновик, не хватает: код, действующая цена, длительность, вид вмешательства'] });
      expect((await load(rows)).body.rows.map((x: { action: string }) => x.action)).toEqual(['same', 'same']);
    });

    it('дозаполняет черновик по названию, пустая ячейка ничего не стирает', async () => {
      await load([{ row: 2, category: 'Виниры', name: 'Винир', includes: ['Оттиски', 'Винир'] }]);
      const r = await load([{ row: 2, code: 'В-1', name: 'винир', priceKop: 3_000_000, durationMin: 90, idsKind: 'ortho' }]);
      expect(r.body.rows[0].action).toBe('update');
      const s = (await manager.get('/services')).body.find((x: { code: string }) => x.code === 'В-1');
      expect(s).toMatchObject({ state: 'draft', missing: [], priceKop: 3_000_000, includes: ['Оттиски', 'Винир'] });
    });

    it('новые цены с будущей даты: в отчёте видно, что было и что станет', async () => {
      await active({ code: 'И-1' }, 500_000);
      const r = await load([{ row: 2, code: 'и-1', priceKop: 600_000 }], false, day(7));
      expect(r.body.rows[0].notes[0].replace(/\s/g, ' ')).toBe(`цена 5 000 ₽ → 6 000 ₽ с ${day(7).split('-').reverse().join('.')}`);
    });

    it('одна ошибка отменяет весь файл и называет строку', async () => {
      const before = await count();
      const r = await load([{ row: 2, name: 'Хорошая', category: 'Кариес' }, { row: 3, name: 'Без раздела' }]);
      expect(r).toMatchObject({ status: 422, body: { code: 'IMPORT_ERRORS', detail: expect.stringContaining('Строка 3: Не указан раздел.') } });
      expect(await count()).toBe(before);
    });

    it('ловит повторы, чужой код, архив и неизвестную специализацию', async () => {
      const archived = await active({ code: 'И-АРХ' });
      await manager.post(`/services/${archived}/archive`);
      await active({ code: 'И-2', name: 'Занятое название' });
      const r = await load(
        [
          { row: 2, name: 'Повтор', category: 'Кариес' },
          { row: 3, name: 'повтор', category: 'Кариес' },
          { row: 4, code: 'И-3', name: 'Занятое название', category: 'Кариес' },
          { row: 5, code: 'И-АРХ' },
          { row: 6, name: 'Со специализацией', category: 'Кариес', specialty: 'астролог' },
          { row: 7, code: 'НЕТ' },
        ],
        true,
      );
      expect(r.body.rows.map((x: { notes: string[] }) => x.notes[0])).toEqual([
        expect.stringContaining('черновик'),
        'Повтор строки 2.',
        'Услуга с таким названием уже есть под кодом И-2.',
        'Услуга в архиве. Сначала верните её.',
        'Специализации «астролог» нет в справочнике.',
        'Кода нет в прейскуранте, а название не указано.',
      ]);
    });

    it('два одинаковых импорта одновременно не создают дублей', async () => {
      const rows = [{ row: 2, name: 'Одновременная', category: 'Гонка' }];
      const r = await Promise.all([load(rows), load(rows)]);
      expect(r.map((x) => x.body.rows[0].action).sort()).toEqual(['create', 'same']);
    });
  });

  describe('причины и источники (РАС-06, РАС-07)', () => {
    const names = async (path: string, by: (x: never) => boolean) => (await doctor.get(`/directories/${path}`)).body.filter(by).map((x: { name: string }) => x.name);

    it('начальные списки совпадают с экранами', async () => {
      expect(await names('cancel-reasons', (r: { forCancel: boolean }) => r.forCancel)).toEqual(['Просьба пациента', 'Болезнь пациента', 'Болезнь врача', 'Ошибка записи', 'Другое']);
      expect(await names('cancel-reasons', (r: { forReschedule: boolean }) => r.forReschedule)).toEqual(['Просьба пациента', 'Болезнь врача', 'Изменение графика клиники', 'Ошибка записи', 'Другое']);
      expect(await names('lead-sources', (r: { active: boolean }) => r.active)).toEqual(['Звонок', 'Сайт', 'Мобильное приложение', 'Лично']);
    });

    it('новая причина встаёт перед «Другое», выключенная не принимается при отмене', async () => {
      const directories = clinic.app.get(DirectoriesService);
      const idOf = (action: 'cancel' | 'reschedule') => clinic.db.transaction().execute((trx) => directories.cancelReasonId(trx, 'Переезд', action));
      const { id } = (await manager.post('/directories/cancel-reasons', { name: 'Переезд', forCancel: true, forReschedule: false })).body;
      expect((await names('cancel-reasons', () => true)).slice(-2)).toEqual(['Переезд', 'Другое']);
      expect(await idOf('cancel')).toBe(id);
      await expect(idOf('reschedule')).rejects.toThrow('Выберите причину');
      expect((await manager.post('/directories/cancel-reasons', { name: 'переезд', forCancel: true, forReschedule: true })).body.code).toBe('DUPLICATE');
      await manager.patch(`/directories/cancel-reasons/${id}`, { active: false });
      await expect(idOf('cancel')).rejects.toThrow('Выберите причину');
    });

    it.each(['waitlist-task-types', 'waitlist-remove-reasons'])('%s: новое значение перед «Другое», повтор и выключение последнего не проходят', async (path) => {
      const { id } = (await manager.post(`/directories/${path}`, { name: 'Проверка' })).body;
      expect((await names(path, () => true)).slice(-2)).toEqual(['Проверка', 'Другое']);
      expect((await manager.post(`/directories/${path}`, { name: 'проверка' })).body.code).toBe('DUPLICATE');
      const all = (await manager.get(`/directories/${path}`)).body as { id: string }[];
      const replies = [];
      for (const x of all) replies.push(await manager.patch(`/directories/${path}/${x.id}`, { active: false }));
      expect(replies.at(-1)!.body.code).toBe('LAST_VALUE');
      for (const x of all) await manager.patch(`/directories/${path}/${x.id}`, { active: x.id !== id });
    });

    it('последний источник и последнюю причину выключить нельзя', async () => {
      const sources = (await manager.get('/directories/lead-sources')).body.filter((s: { active: boolean }) => s.active);
      const replies = [];
      for (const s of sources) replies.push(await manager.patch(`/directories/lead-sources/${s.id}`, { active: false }));
      expect(replies.at(-1)!.body.code).toBe('LAST_VALUE');
      expect(replies.slice(0, -1).every((r) => r.status === 204)).toBe(true);
      for (const s of sources) await manager.patch(`/directories/lead-sources/${s.id}`, { active: true });
      expect((await manager.post('/directories/cancel-reasons', { name: 'Нигде', forCancel: false, forReschedule: false })).status).toBe(422);
    });
  });

  describe('МКБ-10 (ДНВ-03)', () => {
    const load = (rows: object[]) => manager.post('/directories/icd10/import', { rows });

    it('выбрать можно только подрубрику, отменённый код скрыт, повтор ничего не меняет', async () => {
      const rows = [
        { code: 'K02.1', name: 'Кариес дентина' },
        { code: 'K02', name: 'Кариес зубов' },
        { code: 'K02.9', name: 'Кариес зубов неуточненный', active: false },
        { code: 'Z01.2', name: 'Стоматологическое обследование' },
      ];
      expect((await load(rows)).body).toEqual({ available: 2, added: 4, changed: 0 });
      expect((await doctor.get('/directories/icd10')).body.map((d: { code: string }) => d.code)).toEqual(['K02.1', 'Z01.2']);
      expect((await load(rows)).body).toEqual({ available: 2, added: 0, changed: 0 });
    });

    it('чужой раздел и повтор кода отклоняются', async () => {
      expect((await load([{ code: 'A00.0', name: 'Холера' }])).body.detail).toContain('A00.0');
      expect((await load([{ code: 'K05.0', name: 'а' }, { code: 'K05.0', name: 'б' }])).body.detail).toContain('повторяются');
    });
  });

  it('журнал действий цел', async () => {
    const { rows } = await sql<{ broken: number | null }>`SELECT audit_log_first_broken() AS broken`.execute(clinic.db);
    expect(rows[0]!.broken).toBeNull();
  });
});
