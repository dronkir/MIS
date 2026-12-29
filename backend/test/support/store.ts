import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { MaterialsDto } from '../../src/modules/materials/materials.dto';
import type { Client, Reply, TestClinic, TestPerson } from './app';

/** День клиники со сдвигом от сегодняшнего, YYYY-MM-DD. */
export const day = (shift: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date(Date.now() + shift * 86_400_000));

type Staff = Client & { person: TestPerson };
type SupplyLine = { materialId: string; packs: number; lot?: string; expiry?: string };

/** Склады, материалы и документы через API. Поставщики и материалы вымышлены. */
export class Store {
  manager!: Staff;
  assistant!: Staff;
  main!: string;
  room!: string;
  private n = 0;
  constructor(private readonly clinic: TestClinic) {}

  async prepare(): Promise<void> {
    const { db, clinicId } = this.clinic;
    await db.insertInto('room').values([1, 2].map((n) => ({ clinic_id: clinicId, code: `м${n}`, name: `Кабинет ${n}`, sort_order: n }))).execute();
    await sql`SELECT open_books(${clinicId})`.execute(db); // повторный вызов добавляет склады новых кабинетов
    this.manager = await this.clinic.as('manager', 'Громова');
    this.assistant = await this.clinic.as('assistant', 'Белова');
    const { warehouses } = await this.view(this.manager);
    this.main = warehouses[0]!.id;
    this.room = warehouses[1]!.id;
  }

  view = async (as: Client): Promise<MaterialsDto> => ok(await as.get('/materials')).body;
  qty = async (materialId: string, warehouseId: string) =>
    (await this.view(this.manager)).batches.filter((b) => b.materialId === materialId && b.warehouseId === warehouseId).reduce((n, b) => n + b.qty, 0);

  addMaterial = (as: Client, p: object = {}) => as.post('/materials', { name: `Материал ${++this.n}`, category: 'Расходные', unit: 'шт.', packUnit: 'упаковка', packSize: 10, minQty: 0, ...p });
  material = async (p: object = {}): Promise<string> => {
    ok(await this.addMaterial(this.manager, p));
    return (await this.view(this.manager)).materials.find((m) => m.name === `Материал ${this.n}`)!.id;
  };

  orderRaw = (as: Client, lines: object[], key: string = randomUUID()) => as.send('POST', '/material-orders', { supplier: 'ДентаСнаб', lines }, { 'idempotency-key': key });
  order = async (as: Client, lines: object[]) => {
    ok(await this.orderRaw(as, lines));
    return (await this.view(this.manager)).orders[0]!.id;
  };

  supplyRaw = (as: Client, p: object) => as.post('/supplies', { supplier: 'ДентаСнаб', invoiceNo: `Н-${++this.n}`, date: day(0), warehouseId: this.main, ...p });
  supply = async (lines: SupplyLine[], p: object = {}) => {
    ok(await this.supplyRaw(this.manager, { lines: lines.map((l) => ({ lot: '', ...l })), ...p }));
    return (await this.view(this.manager)).supplies[0]!.id;
  };
  checkPrices = async (supplyId: string, packPriceKop: number) => {
    const { lines } = (await this.view(this.manager)).supplies.find((s) => s.id === supplyId)!;
    ok(await this.manager.post(`/supplies/${supplyId}/check-prices`, { prices: lines.map((l) => ({ lineId: l.id, packPriceKop })) }));
  };

  moveRaw = (as: Client, body: object, key: string = randomUUID()) => as.send('POST', '/stock-moves', body, { 'idempotency-key': key });
  move = async (body: object, as: Client = this.assistant) => {
    ok(await this.moveRaw(as, body));
    return (await this.view(this.manager)).moves[0]!.id;
  };

  inventoryRaw = async (as: Client, warehouseId: string, p: object = {}, key: string = randomUUID()) =>
    as.send('POST', '/inventories', { warehouseId, responsibleId: this.assistant.person.employeeId, ...p }, { 'idempotency-key': key });
  saveCounts = (as: Client, id: string, counts: { batchId: string; countedQty: number | null }[]) => as.patch(`/inventories/${id}/counts`, { counts });
  addFound = (as: Client, id: string, p: object, key: string = randomUUID()) => as.send('POST', `/inventories/${id}/found`, { qty: 1, lot: '', ...p }, { 'idempotency-key': key });
  apply = (as: Client, id: string, shortageCause?: string) => as.post(`/inventories/${id}/apply`, { shortageCause });
  /** Черновик, где посчитан весь склад: сколько числится, кроме материалов из found. */
  count = async (as: Client, warehouseId: string, found: Record<string, number> = {}): Promise<string> => {
    const { id } = ok(await this.inventoryRaw(as, warehouseId)).body;
    const batches = (await this.view(as)).batches.filter((b) => b.warehouseId === warehouseId);
    ok(await this.saveCounts(as, id, batches.map((b) => ({ batchId: b.id, countedQty: found[b.materialId] ?? b.qty }))));
    return id;
  };
}

function ok(r: Reply): Reply {
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r;
}
