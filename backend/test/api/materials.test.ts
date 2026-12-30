import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { StockUsageReader } from '../../src/modules/materials/stock-usage.reader';
import { type Client, describeApi, type TestPerson } from '../support/app';
import { day, Store } from '../support/store';

const REASON = { reason: 'ошибка' };
const CAUSE = 'Расход не записали';

describeApi('Материалы (МАТ)', (clinic) => {
  const store = new Store(clinic);
  let manager: Client & { person: TestPerson };
  let assistant: Client & { person: TestPerson };
  let main: string;
  let room: string;
  const { material, supply, move, view, qty } = store;

  beforeAll(async () => {
    await store.prepare();
    ({ manager, assistant, main, room } = store);
  });

  /** Остатки обязаны сходиться с документами при любом порядке операций. */
  const mismatches = async () =>
    (
      await sql`
      WITH docs AS (
        SELECT l.id AS lot, s.warehouse_id AS w, l.packs * m.pack_size AS q FROM supply_line l JOIN supply s ON s.id = l.supply_id JOIN material m ON m.id = l.material_id WHERE s.cancelled_at IS NULL
        UNION ALL SELECT b.lot_id, b.warehouse_id, -x.qty FROM stock_move_lot x JOIN stock_move d ON d.id = x.move_id JOIN stock_batch b ON b.id = x.batch_id WHERE d.cancelled_at IS NULL
        UNION ALL SELECT b.lot_id, b.warehouse_id, x.qty FROM stock_move_lot x JOIN stock_move d ON d.id = x.move_id JOIN stock_batch b ON b.id = x.to_batch_id WHERE d.cancelled_at IS NULL
        UNION ALL SELECT coalesce(b.lot_id, x.id), d.warehouse_id, x.qty FROM stock_receipt_line x JOIN stock_receipt d ON d.id = x.receipt_id LEFT JOIN stock_batch b ON b.id = x.batch_id)
      SELECT b.id, b.qty, sum(d.q) AS docs FROM stock_batch b LEFT JOIN docs d ON d.lot = b.lot_id AND d.w = b.warehouse_id
       GROUP BY b.id HAVING b.qty <> coalesce(sum(d.q), 0)`.execute(clinic.db)
    ).rows;

  describe('доступ', () => {
    it.each(['admin', 'operator', 'doctor'] as const)('%s не видит и не меняет материалы', async (role) => {
      const c = await clinic.as(role);
      const id = randomUUID();
      const replies = [
        await c.get('/materials'),
        await c.post('/materials', {}),
        await c.patch(`/materials/${id}`, {}),
        await c.post('/warehouses', { name: 'X' }),
        await c.post('/material-orders', {}),
        await c.post(`/material-orders/${id}/decision`, { approve: true }),
        await c.post(`/material-orders/${id}/cancel`, REASON),
        await c.post('/supplies', {}),
        await c.post(`/supplies/${id}/check-prices`, { prices: [] }),
        await c.post(`/supplies/${id}/cancel`, REASON),
        await c.post('/stock-moves', {}),
        await c.post(`/stock-moves/${id}/cancel`, REASON),
        await c.post('/inventories', {}),
        await c.patch(`/inventories/${id}/counts`, { counts: [] }),
        await c.post(`/inventories/${id}/apply`, {}),
        await store.addFound(c, id, {}),
        await c.del(`/inventories/${id}/found/${id}`),
        await c.post(`/stock-receipts/${id}/check-prices`, { prices: [] }),
        await c.post(`/inventories/${id}/cancel`, REASON),
      ];
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
    });

    it('ассистент видит остатки и документы, но ни одной закупочной цены', async () => {
      const m = await material();
      await supply([{ materialId: m, packs: 1 }]);
      await store.order(manager, [{ materialId: m, packs: 1 }]);
      await move({ kind: 'transfer', fromId: main, toId: room, lines: [{ materialId: m, qty: 1 }] });
      const counted = await store.count(manager, room);
      await store.addFound(manager, counted, { materialId: m, lot: 'НАЙД' });
      const draft = JSON.stringify((await view(assistant)).inventories);
      await store.apply(manager, counted);
      expect(draft).not.toContain('packPriceKop');
      const v = await view(assistant);
      for (const list of ['materials', 'batches', 'orders', 'supplies', 'moves', 'inventories', 'receipts'] as const) expect(v[list].length, list).toBeGreaterThan(0);
      expect(JSON.stringify(v)).not.toMatch(/price(Kop)|_kop/i);
      expect(JSON.stringify(await view(manager))).toContain('packPriceKop');
    });

    it('цены, согласование и отмена поступления — только у управляющей', async () => {
      const id = randomUUID();
      expect(await assistant.post(`/material-orders/${id}/decision`, { approve: true })).toMatchObject({ status: 403 });
      expect(await assistant.post(`/supplies/${id}/check-prices`, { prices: [] })).toMatchObject({ status: 403 });
      expect(await assistant.post(`/supplies/${id}/cancel`, REASON)).toMatchObject({ status: 403 });
      expect(await assistant.post(`/stock-receipts/${id}/check-prices`, { prices: [] })).toMatchObject({ status: 403 });
    });

    it('чужая клиника не видна и не меняется', async () => {
      const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО Другая', inn: '7700000001', address: 'Москва' }).returning('id').executeTakeFirstOrThrow();
      await sql`SELECT open_books(${other.id})`.execute(clinic.db);
      const foreign = await clinic.db.insertInto('material').values({ clinic_id: other.id, name: 'Чужой', category: 'Г', unit: 'шт.', pack_unit: 'уп.', pack_size: 1 }).returning('id').executeTakeFirstOrThrow();
      const w = await clinic.db.selectFrom('warehouse').select('id').where('clinic_id', '=', other.id).executeTakeFirstOrThrow();
      expect((await view(manager)).materials.map((m) => m.id)).not.toContain(foreign.id);
      expect(await manager.patch(`/materials/${foreign.id}`, { name: 'X', category: 'Y', minQty: 1 })).toMatchObject({ status: 404 });
      expect(await store.supplyRaw(manager, { lines: [{ materialId: foreign.id, packs: 1, lot: '' }] })).toMatchObject({ status: 404 });
      expect(await store.supplyRaw(manager, { warehouseId: w.id, lines: [{ materialId: await material(), packs: 1, lot: '' }] })).toMatchObject({ status: 404 });
    });
  });

  describe('справочник (МАТ-01, МАТ-08)', () => {
    it('у клиники есть основной склад и склад на кабинет; название склада не повторяется', async () => {
      expect((await view(manager)).warehouses.map((w) => w.name)).toEqual(['Основной склад', 'Кабинет 1', 'Кабинет 2']);
      expect(await manager.post('/warehouses', { name: 'ОСНОВНОЙ склад' })).toMatchObject({ body: { code: 'DUPLICATE' } });
    });

    it('у материала меняется минимум, но не размер упаковки', async () => {
      const id = await material({ packSize: 50 });
      const name = `Перчатки ${id}`;
      expect((await assistant.patch(`/materials/${id}`, { name, category: 'Расходные', minQty: 100, medicine: true, packSize: 1, unit: 'кг' })).status).toBe(204);
      expect((await view(manager)).materials.find((m) => m.id === id)).toMatchObject({ name, minQty: 100, packSize: 50, unit: 'шт.', medicine: true });
      await expect(clinic.db.updateTable('material').set({ pack_size: 1 }).where('id', '=', id).execute()).rejects.toMatchObject({ code: '23514' });
      expect(await store.addMaterial(assistant, { name: name.toUpperCase() })).toMatchObject({ body: { code: 'DUPLICATE' } });
      expect(await store.addMaterial(assistant, { packSize: 0 })).toMatchObject({ status: 422 });
    });
  });

  describe('заказы (МАТ-02) и приёмка (МАТ-03)', () => {
    it('заказ ассистента: согласование управляющей, затем приёмка не больше заказанного', async () => {
      const m = await material({ packSize: 50, medicine: true });
      const orderId = await store.order(assistant, [{ materialId: m, packs: 3 }]);
      const line = { materialId: m, packs: 2, lot: 'X1', expiry: day(400) };
      const receive = (l: object = line, p: object = {}) => store.supplyRaw(assistant, { orderId, supplier: undefined, lines: [l], ...p });
      const status = async () => (await view(assistant)).orders.find((o) => o.id === orderId)!.status;
      expect(await status()).toBe('review');
      expect(await receive()).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect(await receive(line, { orderId: undefined, supplier: 'Кто-то' })).toMatchObject({ body: { code: 'ORDER_REQUIRED' } });
      expect(await manager.post(`/material-orders/${orderId}/decision`, { approve: false })).toMatchObject({ status: 422 });
      expect((await manager.post(`/material-orders/${orderId}/decision`, { approve: true })).status).toBe(204);
      expect(await manager.post(`/material-orders/${orderId}/decision`, { approve: true })).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect(await assistant.post(`/material-orders/${orderId}/cancel`, REASON)).toMatchObject({ body: { code: 'PERMISSION_DENIED' } });

      expect(await receive({ ...line, packs: 4 })).toMatchObject({ body: { code: 'OVER_ORDER' } });
      expect(await receive({ ...line, lot: '' })).toMatchObject({ body: { code: 'VALIDATION' } });
      expect(await receive({ ...line, expiry: undefined })).toMatchObject({ body: { code: 'VALIDATION' } });
      expect(await receive({ ...line, expiry: day(-1) })).toMatchObject({ body: { code: 'EXPIRED' } });
      expect(await receive(line, { date: day(1) })).toMatchObject({ status: 422 });
      expect(await qty(m, main)).toBe(0);

      expect((await receive()).status).toBe(204);
      expect(await qty(m, main)).toBe(100);
      expect(await status()).toBe('partial');
      // Разные серии одного материала — две строки, в сумме не больше остатка заказа.
      expect(await store.supplyRaw(assistant, { orderId, supplier: undefined, lines: [{ ...line, packs: 1 }, { ...line, packs: 1, lot: 'X2' }] })).toMatchObject({ body: { code: 'OVER_ORDER' } });
      expect((await receive({ ...line, packs: 1 })).status).toBe(204);
      expect(await status()).toBe('received');
    });

    it('двойное нажатие создаёт один заказ, номера идут подряд и при одновременной работе', async () => {
      const m = await material();
      const before = (await view(manager)).orders.length;
      const key = randomUUID();
      const send = (packs: number, k = key) => store.orderRaw(assistant, [{ materialId: m, packs }], k);
      const replies = await Promise.all([send(1), send(1), send(1), send(2, randomUUID())]);
      expect(replies.map((r) => r.status)).toEqual([204, 204, 204, 204]);
      const { orders } = await view(manager);
      expect(orders.length).toBe(before + 2);
      expect(new Set(orders.map((o) => o.number)).size).toBe(orders.length);
      expect(await send(5)).toMatchObject({ body: { code: 'IDEMPOTENCY_MISMATCH' } });
    });

    it('частично полученный заказ закрывается, полученное остаётся', async () => {
      const m = await material();
      const orderId = await store.order(manager, [{ materialId: m, packs: 5 }]);
      await store.supplyRaw(assistant, { orderId, lines: [{ materialId: m, packs: 2, lot: '' }] });
      expect((await manager.post(`/material-orders/${orderId}/cancel`, { reason: 'поставщик не довёз' })).status).toBe(204);
      expect((await view(manager)).orders.find((o) => o.id === orderId)).toMatchObject({ status: 'received', reason: 'поставщик не довёз' });
      expect(await qty(m, main)).toBe(20);
      expect(await manager.post(`/material-orders/${orderId}/cancel`, REASON)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
    });

    it('одну накладную не принять дважды, даже одновременно; через год номер может повториться', async () => {
      const m = await material();
      const body = { supplier: 'ДентаСнаб', invoiceNo: 'Нак-7', lines: [{ materialId: m, packs: 1, lot: '' }] };
      const both = await Promise.all([store.supplyRaw(manager, body), store.supplyRaw(manager, { ...body, supplier: 'дентаснаб', invoiceNo: 'НАК-7' })]);
      expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
      expect(both.find((r) => r.status === 409)!.body.code).toBe('DUPLICATE');
      expect((await view(manager)).suppliers.filter((s) => s.toLowerCase() === 'дентаснаб')).toHaveLength(1);
      expect((await store.supplyRaw(manager, { ...body, date: day(-400) })).status).toBe(204);
    });

    it('отмена поступления: нельзя, если товар двигали; иначе заказ открывается снова', async () => {
      const m = await material();
      const orderId = await store.order(manager, [{ materialId: m, packs: 2 }]);
      await store.supplyRaw(assistant, { orderId, lines: [{ materialId: m, packs: 2, lot: '' }] });
      const { id } = (await view(manager)).supplies[0]!;
      const moved = await move({ kind: 'transfer', fromId: main, toId: room, lines: [{ materialId: m, qty: 1 }] });
      expect(await manager.post(`/supplies/${id}/cancel`, REASON)).toMatchObject({ body: { code: 'ALREADY_USED' } });
      expect(await qty(m, main)).toBe(19);
      await manager.post(`/stock-moves/${moved}/cancel`, REASON);
      expect((await manager.post(`/supplies/${id}/cancel`, { reason: 'не тот товар' })).status).toBe(204);
      const v = await view(manager);
      expect(v.orders.find((o) => o.id === orderId)!.status).toBe('approved');
      expect(v.supplies[0]).toMatchObject({ id, cancelled: { reason: 'не тот товар' } });
      expect(await qty(m, main)).toBe(0);
      expect(await manager.post(`/supplies/${id}/cancel`, REASON)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect((await store.supplyRaw(assistant, { orderId, lines: [{ materialId: m, packs: 2, lot: '' }] })).status).toBe(204);
    });

    it('сверка ранней накладной не затирает более свежую цену в справочнике', async () => {
      const m = await material();
      const older = await supply([{ materialId: m, packs: 1 }], { date: day(-5) });
      const newer = await supply([{ materialId: m, packs: 1 }]);
      expect(await manager.post(`/supplies/${newer}/check-prices`, { prices: [] })).toMatchObject({ status: 422 });
      await store.checkPrices(newer, 70_000);
      await store.checkPrices(older, 50_000);
      const v = await view(manager);
      expect(v.materials.find((x) => x.id === m)!.packPriceKop).toBe(70_000);
      expect(v.batches.filter((b) => b.materialId === m).map((b) => b.packPriceKop).sort()).toEqual([50_000, 70_000]);
    });
  });

  describe('перемещения и списания (МАТ-04…06)', () => {
    it('первой уходит партия с ближайшим сроком', async () => {
      const m = await material({ packSize: 50 });
      await supply([{ materialId: m, packs: 2, lot: 'БЕЗ СРОКА' }, { materialId: m, packs: 1, lot: 'ПОЗЖЕ', expiry: day(300) }, { materialId: m, packs: 1, lot: 'РАНЬШЕ', expiry: day(30) }]);
      const id = await move({ kind: 'transfer', fromId: main, toId: room, lines: [{ materialId: m, qty: 110 }] });
      expect((await view(assistant)).moves.find((x) => x.id === id)!.lines[0]!.lots.map((l) => [l.lot, l.qty])).toEqual([['РАНЬШЕ', 50], ['ПОЗЖЕ', 50], ['БЕЗ СРОКА', 10]]);
      expect([await qty(m, main), await qty(m, room)]).toEqual([90, 110]);
    });

    it('просроченное нельзя переместить и израсходовать, можно только списать', async () => {
      const m = await material({ packSize: 50 });
      const id = await supply([{ materialId: m, packs: 1, lot: 'Л', expiry: day(0) }, { materialId: m, packs: 1, lot: 'Г', expiry: day(100) }]);
      const lines = [{ materialId: m, qty: 100 }];
      // Срок действует до конца дня: сегодня партия ещё годна.
      expect((await store.moveRaw(assistant, { kind: 'transfer', fromId: main, toId: room, lines })).status).toBe(204);
      // Приёмка просроченного запрещена, поэтому «проходит время»: срок сдвигаем в обход защиты БД.
      await sql`ALTER TABLE supply_line DISABLE TRIGGER supply_line_guard`.execute(clinic.db);
      await clinic.db.updateTable('supply_line').set({ expiry: day(-1) }).where('supply_id', '=', id).where('lot', '=', 'Л').execute();
      await sql`ALTER TABLE supply_line ENABLE TRIGGER supply_line_guard`.execute(clinic.db);
      expect(await store.moveRaw(assistant, { kind: 'transfer', fromId: room, toId: main, lines })).toMatchObject({ body: { code: 'INSUFFICIENT_STOCK' } });
      expect(await store.moveRaw(assistant, { kind: 'writeoff', reason: 'Расход на приёмах', fromId: room, lines })).toMatchObject({ body: { code: 'INSUFFICIENT_STOCK' } });
      expect(await store.moveRaw(assistant, { kind: 'writeoff', reason: 'Истёк срок годности', fromId: room, lines })).toMatchObject({ body: { code: 'INSUFFICIENT_STOCK' } });
      expect((await store.moveRaw(assistant, { kind: 'writeoff', reason: 'Истёк срок годности', fromId: room, lines: [{ materialId: m, qty: 50 }] })).status).toBe(204);
      expect(await qty(m, room)).toBe(50);
      expect(await store.moveRaw(assistant, { kind: 'writeoff', reason: 'Подарили', fromId: room, lines })).toMatchObject({ status: 422 });
    });

    it('если одной строки не хватает, документ не проводится целиком', async () => {
      const [a, b] = [await material(), await material()];
      await supply([{ materialId: a, packs: 1 }]);
      expect(await store.moveRaw(assistant, { kind: 'transfer', fromId: main, toId: room, lines: [{ materialId: a, qty: 1 }, { materialId: b, qty: 1 }] })).toMatchObject({ body: { code: 'INSUFFICIENT_STOCK' } });
      expect(await qty(a, main)).toBe(10);
    });

    it('последнюю упаковку не списать дважды: ни двойным нажатием, ни вдвоём', async () => {
      const m = await material();
      await supply([{ materialId: m, packs: 1 }]);
      const body = { kind: 'writeoff', reason: 'Расход на приёмах', fromId: main, lines: [{ materialId: m, qty: 4 }] };
      const key = randomUUID();
      expect((await Promise.all([store.moveRaw(assistant, body, key), store.moveRaw(assistant, body, key)])).map((r) => r.status)).toEqual([204, 204]);
      expect(await qty(m, main)).toBe(6);
      const race = await Promise.all([store.moveRaw(assistant, body), store.moveRaw(manager, body)]);
      expect(race.map((r) => r.status).sort()).toEqual([204, 409]);
      expect(await qty(m, main)).toBe(2);
    });

    it('отмена возвращает товар в ту же партию; израсходованное не вернуть; дважды не отменить', async () => {
      const m = await material();
      await supply([{ materialId: m, packs: 1 }]);
      const transfer = await move({ kind: 'transfer', fromId: main, toId: room, lines: [{ materialId: m, qty: 6 }] });
      const used = await move({ kind: 'writeoff', reason: 'Расход на приёмах', fromId: room, lines: [{ materialId: m, qty: 1 }] });
      expect(await manager.post(`/stock-moves/${transfer}/cancel`, REASON)).toMatchObject({ body: { code: 'ALREADY_USED' } });
      expect([await qty(m, main), await qty(m, room)]).toEqual([4, 5]);
      expect((await manager.post(`/stock-moves/${used}/cancel`, REASON)).status).toBe(204);
      expect(await manager.post(`/stock-moves/${used}/cancel`, REASON)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect((await manager.post(`/stock-moves/${transfer}/cancel`, REASON)).status).toBe(204);
      expect([await qty(m, main), await qty(m, room)]).toEqual([10, 0]);
    });

    it('ассистент отменяет только свой документ за сегодня', async () => {
      const m = await material();
      await supply([{ materialId: m, packs: 1 }]);
      const body = { kind: 'writeoff', reason: 'Расход на приёмах', fromId: main, lines: [{ materialId: m, qty: 1 }] };
      const foreign = await move(body, manager);
      expect(await assistant.post(`/stock-moves/${foreign}/cancel`, REASON)).toMatchObject({ status: 403 });
      const own = await move(body, assistant);
      expect((await assistant.post(`/stock-moves/${own}/cancel`, REASON)).status).toBe(204);
      const old = await clinic.db
        .insertInto('stock_move')
        .values({ clinic_id: clinic.clinicId, seq: 9000, kind: 'writeoff', date: day(-1), from_id: main, reason: 'Недостача', idempotency_key: randomUUID(), fingerprint: '{}', created_by: assistant.person.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      expect(await assistant.post(`/stock-moves/${old.id}/cancel`, REASON)).toMatchObject({ status: 403 });
    });
  });

  describe('инвентаризация (МАТ-07)', () => {
    /** Свой склад: подсчёт требует каждую партию склада, чужие тесты не мешают. */
    const stocked = async () => {
      const name = `Склад ${randomUUID()}`;
      await manager.post('/warehouses', { name });
      const w = (await view(manager)).warehouses.find((x) => x.name === name)!.id;
      const m = await material();
      await supply([{ materialId: m, packs: 5 }]);
      const moved = await move({ kind: 'transfer', fromId: main, toId: w, lines: [{ materialId: m, qty: 50 }] });
      return { w, m, moved };
    };

    const document = async (id: string) => (await view(manager)).inventories.find((i) => i.id === id)!;

    it('ассистент считает и проводит сам; остатки меняет только проведение', async () => {
      const { w, m, moved } = await stocked();
      const { body } = await store.inventoryRaw(assistant, w, { comment: ' Плановая ' });
      // Пока посчитано не всё, учётного остатка в документе нет.
      expect(await document(body.id)).toMatchObject({ status: 'draft', comment: 'Плановая', responsible: 'Белова Т.', lines: [{ materialId: m }] });
      expect(JSON.stringify(await document(body.id))).not.toMatch(/expectedQty|countedQty/);
      expect(await store.apply(assistant, body.id)).toMatchObject({ status: 422 });

      const [line] = (await document(body.id)).lines;
      expect((await store.saveCounts(assistant, body.id, [{ batchId: line!.batchId, countedQty: 42 }])).status).toBe(204);
      expect((await document(body.id)).lines).toMatchObject([{ expectedQty: 50, countedQty: 42 }]);
      expect(await qty(m, w)).toBe(50);
      expect(await store.apply(assistant, body.id)).toMatchObject({ status: 422 });
      expect(await store.apply(assistant, body.id, 'Потеряли')).toMatchObject({ status: 422 });
      expect((await store.apply(assistant, body.id, CAUSE)).status).toBe(204);
      expect(await qty(m, w)).toBe(42);
      expect(await document(body.id)).toMatchObject({ status: 'applied', applied: { by: 'Белова Т.' }, lines: [{ expectedQty: 50, countedQty: 42 }] });

      for (const r of [await store.apply(assistant, body.id), await manager.post(`/inventories/${body.id}/cancel`, REASON), await store.saveCounts(manager, body.id, [])])
        expect(r).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect(await manager.post(`/stock-moves/${moved}/cancel`, REASON)).toMatchObject({ body: { code: 'ALREADY_COUNTED' } });
      // Документ после подсчёта отменяется как обычно.
      const later = await move({ kind: 'writeoff', reason: 'Расход на приёмах', fromId: w, lines: [{ materialId: m, qty: 2 }] });
      expect((await manager.post(`/stock-moves/${later}/cancel`, REASON)).status).toBe(204);
    });

    it('если после подсчёта товар взяли, заново считают только эту партию', async () => {
      const { w, m } = await stocked();
      const other = await material();
      await supply([{ materialId: other, packs: 1 }]);
      await move({ kind: 'transfer', fromId: main, toId: w, lines: [{ materialId: other, qty: 10 }] });
      const id = await store.count(assistant, w);
      await move({ kind: 'writeoff', reason: 'Расход на приёмах', fromId: w, lines: [{ materialId: m, qty: 5 }] });
      expect(await store.apply(assistant, id)).toMatchObject({ body: { code: 'STOCK_CHANGED' } });
      const stale = (await document(id)).lines.filter((l) => l.recount);
      expect(stale.map((l) => l.materialId)).toEqual([m]);
      await store.saveCounts(assistant, id, [{ batchId: stale[0]!.batchId, countedQty: 44 }]);
      expect((await store.apply(assistant, id, CAUSE)).status).toBe(204);
      expect([await qty(m, w), await qty(other, w)]).toEqual([44, 10]);
    });

    it('товар, принятый на склад во время подсчёта, тоже надо посчитать', async () => {
      const { w } = await stocked();
      const id = await store.count(assistant, w);
      const late = await material();
      await supply([{ materialId: late, packs: 1 }], { warehouseId: w });
      expect(await store.apply(assistant, id)).toMatchObject({ status: 422 });
      expect((await document(id)).lines.filter((l) => l.countedQty === undefined).map((l) => l.materialId)).toEqual([late]);
    });

    it('по складу один черновик; повтор запроса не создаёт второй; отменённый остаётся в списке', async () => {
      const { w, m } = await stocked();
      const key = randomUUID();
      const { body, status } = await store.inventoryRaw(assistant, w, {}, key);
      expect(status).toBe(201);
      expect((await store.inventoryRaw(assistant, w, {}, key)).body.id).toBe(body.id);
      expect(await store.inventoryRaw(assistant, w, { comment: 'другое' }, key)).toMatchObject({ body: { code: 'IDEMPOTENCY_MISMATCH' } });
      expect(await store.inventoryRaw(manager, w)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect(await manager.post(`/inventories/${body.id}/cancel`, { reason: ' ' })).toMatchObject({ status: 422 });
      expect((await assistant.post(`/inventories/${body.id}/cancel`, REASON)).status).toBe(204);
      expect(await document(body.id)).toMatchObject({ status: 'cancelled', cancelled: { reason: 'ошибка', by: 'Белова Т.' } });
      expect(await qty(m, w)).toBe(50);
      expect((await store.inventoryRaw(manager, w)).status).toBe(201);
    });

    it('чужая партия, дробь и ответственный не из ассистентов не принимаются; цифру можно стереть', async () => {
      const { w } = await stocked();
      const doctor = await clinic.as('doctor');
      expect(await store.inventoryRaw(assistant, w, { responsibleId: doctor.person.employeeId })).toMatchObject({ status: 422 });
      const id = await store.count(assistant, w, {});
      const [{ batchId }] = (await document(id)).lines as [{ batchId: string }];
      for (const countedQty of [-1, 1.5]) expect(await store.saveCounts(assistant, id, [{ batchId, countedQty }])).toMatchObject({ status: 422 });
      const elsewhere = (await view(manager)).batches.find((b) => b.warehouseId === main)!;
      expect(await store.saveCounts(assistant, id, [{ batchId: elsewhere.id, countedQty: 1 }])).toMatchObject({ status: 404 });
      expect((await store.saveCounts(assistant, id, [{ batchId, countedQty: null }])).status).toBe(204);
      expect((await document(id)).lines[0]!.countedQty).toBeUndefined();
    });

    it('недостачу списывает один документ, лишнее и найденное приходует другой; отдельно их не отменить', async () => {
      const { w, m } = await stocked();
      const more = await material({ packSize: 1 });
      await supply([{ materialId: more, packs: 4 }], { warehouseId: w });
      const id = await store.count(assistant, w, { [m]: 0, [more]: 6 });
      const key = randomUUID();
      const found = { materialId: m, qty: 5, lot: ' НОВ-1 ', expiry: day(-3) };
      expect((await Promise.all([store.addFound(assistant, id, found, key), store.addFound(assistant, id, found, key)])).map((x) => x.status)).toEqual([204, 204]);
      expect(await store.addFound(assistant, id, { ...found, qty: 6 }, key)).toMatchObject({ body: { code: 'IDEMPOTENCY_MISMATCH' } });
      expect((await document(id)).found).toMatchObject([{ materialId: m, qty: 5, lot: 'НОВ-1', expiry: day(-3) }]);
      expect([await qty(m, w), await qty(more, w)]).toEqual([50, 4]);
      const both = await Promise.all([store.apply(assistant, id, CAUSE), store.apply(manager, id, CAUSE)]);
      expect(both.map((x) => x.status).sort()).toEqual([204, 409]);

      const v = await view(manager);
      const writeoff = v.moves.find((x) => x.inventoryId === id)!;
      const receipt = v.receipts.find((x) => x.inventoryId === id)!;
      expect(await document(id)).toMatchObject({ writeoffId: writeoff.id, receiptId: receipt.id, found: [{ lot: 'НОВ-1' }] });
      expect(writeoff).toMatchObject({ kind: 'writeoff', reason: 'Недостача', cause: CAUSE, fromId: w, lines: [{ materialId: m, qty: 50 }] });
      expect(receipt.number).toMatch(/^ОП-\d{4}$/);
      expect(receipt.lines.map((l) => [l.materialId, l.qty, Boolean(l.batchId)])).toEqual([[more, 2, true], [m, 5, false]]);
      expect([await qty(m, w), await qty(more, w)]).toEqual([5, 6]);
      expect(await manager.post(`/stock-moves/${writeoff.id}/cancel`, REASON)).toMatchObject({ body: { code: 'ALREADY_COUNTED' } });
      // Просроченную находку переместить нельзя, списать можно.
      const line = { fromId: w, lines: [{ materialId: m, qty: 5 }] };
      expect(await store.moveRaw(assistant, { kind: 'transfer', toId: room, ...line })).toMatchObject({ body: { code: 'INSUFFICIENT_STOCK' } });
      expect((await store.moveRaw(assistant, { kind: 'writeoff', reason: 'Истёк срок годности', ...line })).status).toBe(204);
    });

    it('без расхождений документов нет', async () => {
      const { w } = await stocked();
      const id = await store.count(assistant, w);
      expect((await store.apply(assistant, id)).status).toBe(204);
      expect(await document(id)).toMatchObject({ status: 'applied', found: [] });
      expect(Object.keys(await document(id))).not.toEqual(expect.arrayContaining(['writeoffId']));
      expect(JSON.stringify(await document(id))).not.toMatch(/receiptId|writeoffId/);
    });

    it('цена находки — последней поставки; управляющая исправляет её и там, куда партию переместили', async () => {
      const { w, m } = await stocked();
      const s = await supply([{ materialId: m, packs: 1 }]);
      await store.checkPrices(s, 7_000);
      const id = await store.count(assistant, w);
      await store.addFound(assistant, id, { materialId: m, qty: 5, lot: 'ЦЕНА' });
      await store.apply(assistant, id);
      const doc = async () => (await view(manager)).receipts.find((x) => x.inventoryId === id)!;
      const { id: receiptId, lines, pricesCheckedAt } = await doc();
      expect([lines[0]!.packPriceKop, pricesCheckedAt]).toEqual([7_000, undefined]);
      await move({ kind: 'transfer', fromId: w, toId: room, lines: [{ materialId: m, qty: 55 }] });
      expect(await manager.post(`/stock-receipts/${receiptId}/check-prices`, { prices: [] })).toMatchObject({ status: 422 });
      expect((await manager.post(`/stock-receipts/${receiptId}/check-prices`, { prices: [{ lineId: lines[0]!.id, packPriceKop: 5_000 }] })).status).toBe(204);
      const v = await view(manager);
      expect(v.batches.filter((b) => b.lot === 'ЦЕНА').map((b) => [b.warehouseId, b.qty, b.packPriceKop])).toEqual([[room, 5, 5_000]]);
      expect(v.materials.find((x) => x.id === m)!.packPriceKop).toBe(7_000);
      expect((await doc()).pricesCheckedAt).toBeDefined();
    });

    it('партию из списка находкой не назвать; лекарству нужны серия и срок; лишнюю строку убирают', async () => {
      const { w } = await stocked();
      const med = await material({ medicine: true });
      await supply([{ materialId: med, packs: 1, lot: 'Лек-1', expiry: day(90) }], { warehouseId: w });
      const id = await store.count(assistant, w);
      const add = (p: object) => store.addFound(assistant, id, { materialId: med, lot: 'Лек-2', expiry: day(90), ...p });
      expect(await add({ lot: 'лек-1' })).toMatchObject({ body: { code: 'DUPLICATE' } });
      expect(await add({ lot: '' })).toMatchObject({ status: 422 });
      expect(await add({ expiry: undefined })).toMatchObject({ status: 422 });
      expect(await add({ qty: 0 })).toMatchObject({ status: 422 });
      expect((await add({})).status).toBe(204);
      expect(await add({ lot: 'ЛЕК-2' })).toMatchObject({ body: { code: 'DUPLICATE' } });
      const [f] = (await document(id)).found;
      expect((await assistant.del(`/inventories/${id}/found/${f!.id}`)).status).toBe(204);
      expect(await assistant.del(`/inventories/${id}/found/${f!.id}`)).toMatchObject({ status: 404 });
      await store.apply(assistant, id);
      expect(await add({})).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect((await document(id)).found).toEqual([]);
    });

    it('если находку успели принять документом, она не считается дважды; пустой склад заполняется находками', async () => {
      const { w } = await stocked();
      const m = await material();
      const id = await store.count(assistant, w);
      await store.addFound(assistant, id, { materialId: m, qty: 10, lot: 'П-1' });
      await supply([{ materialId: m, packs: 1, lot: 'п-1' }], { warehouseId: w });
      const late = (await document(id)).lines.find((l) => l.materialId === m)!;
      await store.saveCounts(assistant, id, [{ batchId: late.batchId, countedQty: 10 }]);
      expect(await store.apply(assistant, id)).toMatchObject({ body: { code: 'STOCK_CHANGED' } });

      const name = `Пустой ${randomUUID()}`;
      await manager.post('/warehouses', { name });
      const empty = (await view(manager)).warehouses.find((x) => x.name === name)!.id;
      const { body } = await store.inventoryRaw(assistant, empty);
      expect(await store.apply(assistant, body.id)).toMatchObject({ status: 422 });
      await store.addFound(assistant, body.id, { materialId: m, qty: 3 });
      expect((await store.apply(assistant, body.id)).status).toBe(204);
      expect(await qty(m, empty)).toBe(3);
    });

    it('исправленная цифра подсчёта остаётся в журнале', async () => {
      const { w } = await stocked();
      const id = await store.count(assistant, w);
      const [{ batchId }] = (await document(id)).lines as [{ batchId: string }];
      await store.saveCounts(assistant, id, [{ batchId, countedQty: 48 }]);
      const log = await clinic.db.selectFrom('audit_log').select('summary').where('entity', '=', 'inventory').where('entity_id', '=', id).execute();
      expect(log.map((l) => l.summary).join()).toContain('50 → 48');
    });
  });

  it('расход для «Отчётов»: списания без отменённых и расхождения подсчёта, по цене партии', async () => {
    const m = await material();
    const s = await supply([{ materialId: m, packs: 3 }]);
    await store.checkPrices(s, 10_000);
    await move({ kind: 'transfer', fromId: main, toId: room, lines: [{ materialId: m, qty: 9 }] });
    await move({ kind: 'writeoff', reason: 'Расход на приёмах', fromId: room, lines: [{ materialId: m, qty: 3 }] });
    const wrong = await move({ kind: 'writeoff', reason: 'Недостача', fromId: room, lines: [{ materialId: m, qty: 1 }] });
    await manager.post(`/stock-moves/${wrong}/cancel`, REASON);
    await store.apply(manager, await store.count(manager, room, { [m]: 4 }), CAUSE);
    const usage = async (from: string, to: string) => (await new StockUsageReader().usage(clinic.db, clinic.clinicId, from, to)).filter((u) => u.materialId === m);
    expect(await usage(day(0), day(0))).toEqual([
      expect.objectContaining({ reason: 'Инвентаризация', qty: 2, costKop: 2_000 }),
      expect.objectContaining({ reason: 'Расход на приёмах', qty: 3, costKop: 3_000 }),
    ]);
    expect(await usage(day(-10), day(-1))).toEqual([]);
  });

  it('документы нельзя удалить и переписать в обход сервера, остатки сходятся с ними', async () => {
    expect((await clinic.db.selectFrom('stock_batch').select('id').execute()).length).toBeGreaterThan(10);
    expect(await mismatches()).toEqual([]);
    await expect(clinic.db.deleteFrom('supply').execute()).rejects.toThrow(/forbidden/);
    await expect(clinic.db.updateTable('supply_line').set({ packs: 1000 }).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(clinic.db.updateTable('stock_move').set({ date: day(-3) }).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(clinic.db.updateTable('stock_batch').set({ qty: -1 }).execute()).rejects.toMatchObject({ code: '23514' });
  });
});
