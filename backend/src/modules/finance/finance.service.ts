import { Injectable } from '@nestjs/common';
import { type Insertable, sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { dayText, rub, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { DB } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { type DayTakings, TakingsReader } from '../billing/takings.reader';
import { type Books, BooksService, docNo } from '../books/books.service';
import { SupplyReader } from '../materials/supply-reader';
import { type Change, firstShortDay } from './balance';
import {
  type AccountKind,
  EXPENSE_CATEGORIES,
  FEE_CATEGORY,
  type FinanceDto,
  type FinKind,
  type FinOperationDto,
  INCOME_CATEGORIES,
  MATERIALS_CATEGORY,
  type NewFinOperationDto,
  OTHER_CATEGORY,
  PATIENT_CATEGORY,
  type PayableDto,
} from './finance.dto';
import { SettlementsService } from './settlements';

const now = sql<Date>`now()`;
/** Строки из кассы хранятся не здесь, поэтому id у них составной. */
const AUTO = 'auto-';
const number = (seq: number) => docNo('Ф', seq);
const KIND_TEXT: Record<FinKind, string> = { income: 'поступление', expense: 'списание', transfer: 'перемещение' };

interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  registerId: string | null;
  active: boolean;
}

/** Деньги клиники (ФИН-01…07). Любое изменение начинается с BooksService.lock. */
@Injectable()
export class FinanceService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
    private readonly takings: TakingsReader,
    private readonly supplies: SupplyReader,
    private readonly settlements: SettlementsService,
  ) {}

  /** Всё читается из одного снимка БД: остатки счетов сходятся со списком операций. */
  async view(actor: Actor): Promise<FinanceDto> {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const { clinicId } = actor;
        const books = await trx.selectFrom('books').selectAll().where('clinic_id', '=', clinicId).executeTakeFirst();
        if (!books) throw new ApiException('BOOKS_NOT_OPEN', 'Учёт клиники не начат. Сообщите администратору системы.');
        const accounts = await this.accounts(trx, actor);
        const takings = await this.takings.daily(trx, clinicId, books.start_date);
        const operations = await this.operations(trx, actor);
        const auto = takings.map((t) => takingsOperation(t, accounts));
        const all = [...operations, ...auto];
        const balance = (id: string) => sum(all.filter((o) => !o.cancelled), (o) => effectOn(o, id));
        // Отключённая касса нужна, только пока по ней есть что показать.
        const shown = accounts.filter((a) => a.active || all.some((o) => o.accountId === a.id || o.toAccountId === a.id));
        const payables = await this.payables(trx, actor);
        const prepaid = await this.settlements.prepayments(trx, clinicId);
        const suppliers = await trx.selectFrom('supplier').select(['id', 'name']).where('clinic_id', '=', clinicId).orderBy('name').execute();
        return {
          startDate: books.start_date,
          closedThrough: books.closed_through ?? undefined,
          accounts: shown.map(({ id, name, kind }) => ({ id, name, kind, balanceKop: balance(id) })),
          operations: all.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
          payables: payables.map(({ supplierId: _, ...p }) => p),
          prepayments: suppliers.map((s) => ({ supplier: s.name, leftKop: sum(prepaid.filter((p) => p.supplierId === s.id), (p) => p.leftKop) })).filter((p) => p.leftKop > 0),
          suppliers: suppliers.map((s) => s.name),
        };
      });
  }

  async create(actor: Actor, key: string, input: NewFinOperationDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const books = await this.books.lock(trx, actor);
      if (await this.books.isRepeat(trx, actor, 'fin_operation', key, input)) return;
      this.books.assertNotFuture(books, input.date);
      if (input.date < books.startDate) throw invalid(`Учёт ведётся с ${dayText(books.startDate)}: более ранняя дата недоступна.`);
      assertOpen(books, input.date);
      const accounts = await this.accounts(trx, actor);
      const account = accountOf(accounts, input.accountId);

      const seq = await this.books.nextSeq(trx, actor, 'fin_operation');
      const base = { clinic_id: actor.clinicId, date: input.date, account_id: account.id, created_by: actor.userId };
      const own = { ...base, seq, kind: input.kind, amount_kop: input.amountKop, comment: input.comment, idempotency_key: key, fingerprint: JSON.stringify(input) };

      if (input.kind === 'transfer') {
        if (!input.toAccountId) throw invalid('Укажите, на какой счёт перемещаете.');
        const to = accountOf(accounts, input.toAccountId);
        if (to.id === account.id) throw invalid('Счета должны быть разными.');
        const feeKop = input.feeKop ?? 0;
        await this.assertCovered(trx, actor, books, account, [{ date: input.date, deltaKop: -input.amountKop - feeKop }]);
        const id = await this.insert(trx, { ...own, to_account_id: to.id, counterparty: input.counterparty });
        if (feeKop > 0) await this.insert(trx, { ...base, seq: seq + 1, kind: 'expense', amount_kop: feeKop, category: FEE_CATEGORY, transfer_id: id, comment: `К перемещению ${number(seq)}` });
        return this.log(trx, actor, 'create', id, `${number(seq)}, перемещение ${rub(input.amountKop)}: ${account.name} → ${to.name}${feeKop > 0 ? `, комиссия ${rub(feeKop)}` : ''}`);
      }

      const { kind, category } = input;
      if (!category || !(kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).includes(category)) throw invalid('Выберите статью.');
      if (category === OTHER_CATEGORY && !input.comment) throw invalid('Для статьи «Прочее» напишите комментарий.');
      if (kind === 'expense') await this.assertCovered(trx, actor, books, account, [{ date: input.date, deltaKop: -input.amountKop }]);
      const party = kind === 'expense' && category === MATERIALS_CATEGORY ? await this.supplierOf(trx, actor, input) : { counterparty: input.counterparty };
      if (input.supplyId && !('supply_id' in party)) throw invalid('Поставку можно оплатить только статьёй «Материалы».');
      const id = await this.insert(trx, { ...own, category, ...party });
      await this.log(trx, actor, 'create', id, `${number(seq)}, ${KIND_TEXT[kind]} ${rub(input.amountKop)}, ${category}`);
    });
  }

  async cancel(actor: Actor, id: string, reason: string): Promise<void> {
    if (id.startsWith(AUTO)) throw new ApiException('AUTO_OPERATION', 'Оплаты пациентов меняются только через кассу: возвратом или чеком коррекции.');
    await this.db.transaction().execute(async (trx) => {
      const books = await this.books.lock(trx, actor);
      const op = await trx.selectFrom('fin_operation').selectAll().where(sql<string>`id::text`, '=', id.toLowerCase()).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!op) throw notFound('Операция не найдена.');
      if (op.cancelled_at) throw new ApiException('INVALID_STATUS', 'Операция уже отменена.');
      if (op.transfer_id) throw invalid('Комиссия отменяется вместе с перемещением.');
      assertOpen(books, op.date);
      // Отмена возвращает деньги на счёт, откуда они ушли. В минус может уйти только счёт, на который они пришли.
      const received = op.kind === 'income' ? op.account_id : op.to_account_id;
      if (received) await this.assertCovered(trx, actor, books, accountOf(await this.accounts(trx, actor), received), [{ date: op.date, deltaKop: -op.amount_kop }]);
      await trx
        .updateTable('fin_operation')
        .set({ cancelled_at: now, cancelled_by: actor.userId, cancel_reason: reason })
        .where((eb) => eb.or([eb('id', '=', op.id), eb('transfer_id', '=', op.id)]))
        .execute();
      // Отменённая предоплата больше ничего не закрывает: поставка снова ждёт оплаты.
      await this.settlements.release(trx, actor, { operationId: op.id });
      await this.log(trx, actor, 'cancel', op.id, `${number(op.seq)}, отмена: ${reason}`);
    });
  }

  /** ФИН-07. Деньги второй раз не списываются. */
  async offsetPrepayment(actor: Actor, supplyId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      const supply = await this.payable(trx, actor, supplyId);
      if (!supply) throw notFound('Поставка не найдена.');
      if (!supply.checked) throw notChecked();
      let due = supply.dueKop;
      const parts: { operation_id: string; amount_kop: number }[] = [];
      for (const p of await this.settlements.prepayments(trx, actor.clinicId)) {
        const amount_kop = Math.min(due, p.leftKop);
        if (p.supplierId !== supply.supplierId || amount_kop <= 0) continue;
        parts.push({ operation_id: p.operationId, amount_kop });
        due -= amount_kop;
      }
      if (parts.length === 0) throw new ApiException('INVALID_STATUS', 'Зачитывать нечего: поставка оплачена или предоплаты этому поставщику нет.');
      await trx.insertInto('prepayment_offset').values(parts.map((p) => ({ ...p, supply_id: supplyId, created_by: actor.userId }))).execute();
      await this.audit.write(trx, actor, { action: 'update', entity: 'supply', entityId: supplyId, summary: `накладная ${supply.invoiceNo}: зачтена предоплата ${rub(supply.dueKop - due)}` });
    });
  }

  /** ФИН-06. */
  async closePeriod(actor: Actor, through: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const books = await this.books.lock(trx, actor);
      if (through < books.startDate) throw invalid(`Учёт ведётся с ${dayText(books.startDate)}: выберите более позднюю дату.`);
      if (through >= books.today) throw invalid('Закрыть можно только прошедшие дни.');
      if (books.closedThrough && through <= books.closedThrough) throw invalid(`Период уже закрыт по ${dayText(books.closedThrough)}.`);
      await this.setClosed(trx, actor, through, `период закрыт по ${dayText(through)}`);
    });
  }

  async reopenPeriod(actor: Actor, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { closedThrough } = await this.books.lock(trx, actor);
      if (!closedThrough) throw new ApiException('INVALID_STATUS', 'Закрытого периода нет.');
      await this.setClosed(trx, actor, null, `открыт период, закрытый по ${dayText(closedThrough)}: ${reason}`);
    });
  }

  // ------------------------------------------------------------- внутреннее

  private async setClosed(trx: Trx, actor: Actor, closed_through: string | null, summary: string): Promise<void> {
    await trx.updateTable('books').set({ closed_through }).where('clinic_id', '=', actor.clinicId).execute();
    await this.audit.write(trx, actor, { action: 'update', entity: 'books', entityId: actor.clinicId, summary });
  }

  /** Счёт кассы называется по кабинету, где она стоит. */
  private async accounts(trx: Trx, actor: Actor): Promise<Account[]> {
    const rows = await trx
      .selectFrom('fin_account as a')
      .leftJoin('cash_register as c', 'c.id', 'a.register_id')
      .leftJoin('room as r', 'r.id', 'c.room_id')
      .select(['a.id', 'a.name', 'a.kind', 'a.register_id as registerId', 'r.name as room', 'c.is_active as isActive'])
      .where('a.clinic_id', '=', actor.clinicId)
      .orderBy('a.sort_order')
      .orderBy('r.sort_order')
      .orderBy('a.name')
      .execute();
    return rows.map(({ room, isActive, ...a }) => ({ ...a, kind: a.kind as AccountKind, active: isActive !== false, name: room ? `Касса: ${room}${isActive ? '' : ' (отключена)'}` : a.name }));
  }

  private async operations(trx: Trx, actor: Actor): Promise<FinOperationDto[]> {
    const rows = await trx
      .selectFrom('fin_operation as o')
      .leftJoin('supplier as s', 's.id', 'o.supplier_id')
      .selectAll('o')
      .select('s.name as supplier')
      .where('o.clinic_id', '=', actor.clinicId)
      .orderBy('o.date', 'desc')
      .orderBy('o.seq', 'desc')
      .execute();
    const names = await staffNames(trx, rows.flatMap((r) => [r.created_by, r.cancelled_by]));
    return rows.map((o) => ({
      id: o.id,
      number: number(o.seq),
      kind: o.kind as FinKind,
      date: o.date,
      accountId: o.account_id,
      toAccountId: o.to_account_id ?? undefined,
      amountKop: o.amount_kop,
      category: o.category ?? undefined,
      counterparty: o.supplier ?? o.counterparty ?? undefined,
      comment: o.comment ?? undefined,
      supplyId: o.supply_id ?? undefined,
      transferId: o.transfer_id ?? undefined,
      createdBy: names.get(o.created_by) ?? '',
      createdAt: o.created_at.toISOString(),
      cancelled: o.cancelled_at ? { at: o.cancelled_at.toISOString(), by: names.get(o.cancelled_by!) ?? '', reason: o.cancel_reason! } : undefined,
    }));
  }

  private async payables(trx: Trx, actor: Actor, supplyId?: string): Promise<(PayableDto & { supplierId: string })[]> {
    const costs = await this.supplies.costs(trx, actor.clinicId, supplyId);
    const settled = await this.settlements.bySupply(trx, actor.clinicId, supplyId);
    return costs.map((c) => {
      const { paidKop, offsetKop } = settled.get(c.supplyId) ?? { paidKop: 0, offsetKop: 0 };
      return { ...c, offsetKop, dueKop: c.totalKop - paidKop - offsetKop };
    });
  }

  private async payable(trx: Trx, actor: Actor, supplyId: string) {
    return (await this.payables(trx, actor, supplyId))[0];
  }

  /** ФИН-03, ФИН-07: оплата поставки или предоплата. Поставщик известен всегда, иначе предоплату не зачесть. */
  private async supplierOf(trx: Trx, actor: Actor, input: NewFinOperationDto): Promise<{ supplier_id: string; supply_id?: string }> {
    if (!input.supplyId) {
      if (!input.counterparty) throw invalid('Укажите, какому поставщику предоплата: иначе её нельзя будет зачесть.');
      return { supplier_id: (await this.books.supplier(trx, actor, input.counterparty)).id };
    }
    const p = await this.payable(trx, actor, input.supplyId);
    if (p && !p.checked) throw notChecked();
    if (!p || p.dueKop <= 0) throw new ApiException('ALREADY_PAID', 'Эта поставка уже оплачена или отменена.');
    if (input.amountKop > p.dueKop) throw new ApiException('OVERPAY', `По накладной № ${p.invoiceNo} осталось оплатить ${rub(p.dueKop)}.`);
    if (input.date < p.date) throw invalid('Оплата не может быть раньше поставки. Предоплату проведите без привязки к поставке.');
    return { supplier_id: p.supplierId, supply_id: p.supplyId };
  }

  private async assertCovered(trx: Trx, actor: Actor, books: Books, account: Account, changes: Change[]): Promise<void> {
    const { rows } = await sql<Change>`
      SELECT date, sum(CASE WHEN kind = 'income' OR to_account_id = ${account.id} THEN amount_kop ELSE -amount_kop END)::bigint AS "deltaKop"
        FROM fin_operation
       WHERE clinic_id = ${actor.clinicId} AND cancelled_at IS NULL AND ${account.id}::uuid IN (account_id, to_account_id)
       GROUP BY date`.execute(trx);
    const takings = account.kind === 'till' || account.kind === 'transit' ? await this.takings.daily(trx, actor.clinicId, books.startDate) : [];
    const day = firstShortDay([...rows, ...takings.filter((t) => belongs(t, account)).map((t) => ({ date: t.date, deltaKop: t.amountKop }))], changes);
    if (day) throw new ApiException('INSUFFICIENT_FUNDS', `Не хватает денег на счёте «${account.name}»: на ${dayText(day)} остаток стал бы отрицательным.`);
  }

  private async insert(trx: Trx, values: Insertable<DB['fin_operation']>): Promise<string> {
    const { id } = await trx.insertInto('fin_operation').values(values).returning('id').executeTakeFirstOrThrow();
    return id;
  }

  private log(trx: Trx, actor: Actor, action: string, id: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'fin_operation', entityId: id, summary });
  }
}

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const notChecked = () => new ApiException('PRICES_NOT_CHECKED', 'Сначала сверьте цены поставки с накладной в разделе «Материалы».');

function accountOf(accounts: Account[], id: string): Account {
  const a = accounts.find((x) => x.id === id);
  if (!a) throw notFound('Счёт не найден.');
  return a;
}

function assertOpen(books: Books, date: string): void {
  if (books.closedThrough && date <= books.closedThrough) throw new ApiException('PERIOD_CLOSED', `Период закрыт по ${dayText(books.closedThrough)}. Проведите исправление текущей датой или откройте период.`);
}

function effectOn(o: FinOperationDto, accountId: string): number {
  if (o.toAccountId === accountId) return o.amountKop;
  if (o.accountId !== accountId) return 0;
  return o.kind === 'income' ? o.amountKop : -o.amountKop;
}

const belongs = (t: DayTakings, a: Account) => (t.registerId ? a.registerId === t.registerId : a.kind === 'transit');

/** ФИН-02: оплаты пациентов одной строкой на день и счёт. */
const takingsOperation = (t: DayTakings, accounts: Account[]): FinOperationDto => ({
  id: `${AUTO}${t.date}-${t.registerId ?? 'transit'}`,
  number: 'Касса',
  kind: 'income',
  date: t.date,
  accountId: accounts.find((a) => belongs(t, a))!.id,
  amountKop: t.amountKop,
  category: PATIENT_CATEGORY,
  comment: `Оплат и возвратов: ${t.operations}`,
  auto: true,
  createdBy: 'Система',
  createdAt: t.lastAt.toISOString(),
});
