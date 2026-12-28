import { HttpStatus, Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday, shortNameOf } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { Json, Service } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type {
  CategoryDto,
  CategoryInputDto,
  Direction,
  IdDto,
  IdsKind,
  ImportDto,
  ImportResultDto,
  ImportRowDto,
  ImportRowResultDto,
  PriceDto,
  PriceInputDto,
  PricelistServiceDto,
  ServiceDto,
  ServiceInputDto,
  ServiceState,
  UpdateServiceDto,
} from './pricelist.dto';

type ServiceRow = Selectable<Service>;
/** Карточка услуги целиком: поля таблицы и состав. */
type Card = Pick<ServiceRow, 'code' | 'name' | 'category_id' | 'nmu_code' | 'default_minutes' | 'ids_kind' | 'specialty_id' | 'is_consultation' | 'summary' | 'doctor_note'> & {
  includes: string[];
};
type LogEntry = { id: string; action: string; summary: string; diff?: Record<string, [Json, Json]>; entity?: string };

/** Снимок услуги для плана, приёма и записи (ПЛН-03, ПРС-04). */
export interface ServiceQuote {
  id: string;
  code: string;
  name: string;
  priceKop: number;
  minutes: number;
  idsKind: IdsKind;
  isConsultation: boolean;
  includes: string[];
}

const LABELS = {
  code: 'код',
  name: 'название',
  category_id: 'раздел',
  nmu_code: 'код НМУ',
  default_minutes: 'длительность',
  ids_kind: 'вид вмешательства',
  specialty_id: 'специализация',
  is_consultation: 'признак консультации',
  summary: 'кратко для пациента',
  doctor_note: 'подсказка врачу',
  includes: 'состав',
} as const satisfies Record<keyof Card, string>;

const now = sql<Date>`now()`;
const opt = <T>(v: T | null): T | undefined => v ?? undefined;
const rub = (kop: number) => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(kop / 100)} ₽`;
const ruDate = (d: string) => d.split('-').reverse().join('.');
const stateOf = (s: Pick<ServiceRow, 'is_active' | 'archived_at'>): ServiceState => (s.is_active ? 'active' : s.archived_at ? 'archived' : 'draft');

function byService<T extends { service_id: string }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(r.service_id);
    if (list) list.push(r);
    else map.set(r.service_id, [r]);
  }
  return map;
}

/** Без чего услугу нельзя записать, оказать и пробить в чеке. */
function missingOf(s: Pick<Card, 'code' | 'default_minutes' | 'ids_kind'>, priceKop: number | undefined): string[] {
  return [
    !s.code && 'код',
    priceKop === undefined && 'действующая цена',
    s.default_minutes === null && 'длительность',
    !s.ids_kind && 'вид вмешательства',
  ].filter((x) => x !== false);
}

/** Откат пробного импорта: те же проверки и запись, что в настоящем, но без сохранения. */
class DryRun extends Error {
  constructor(readonly result: ImportResultDto) {
    super('dry run');
  }
}

/** Прейскурант (ПРС). Ничего не удаляется: услуга уходит в архив, прошедшие цены неизменны. */
@Injectable()
export class PricelistService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- чтение

  /** Для записи, плана и приёма. Черновиков нет; архивные нужны, чтобы показать старые планы и визиты. */
  async services(actor: Actor): Promise<ServiceDto[]> {
    const rows = await this.rows(this.db, actor.clinicId);
    return rows
      .filter((s) => s.state !== 'draft' && s.missing.length === 0)
      .map((s) => ({
        id: s.id,
        code: s.code!,
        name: s.name,
        category: s.categoryName,
        durationMin: s.durationMin!,
        priceKop: s.priceKop!,
        idsKind: s.idsKind!,
        specialty: s.specialty,
        consultation: s.consultation,
        summary: s.summary,
        doctorNote: s.doctorNote,
        includes: s.includes,
        archived: s.state === 'archived',
      }));
  }

  /** Для управляющей: с черновиками, историей цен и тем, чего не хватает. */
  async all(actor: Actor): Promise<PricelistServiceDto[]> {
    return (await this.rows(this.db, actor.clinicId)).map(({ categoryName: _, ...s }) => s);
  }

  async categories(actor: Actor): Promise<CategoryDto[]> {
    const rows = await this.db.selectFrom('service_category').select(['id', 'name', 'direction']).where('clinic_id', '=', actor.clinicId).orderBy('sort_order').orderBy('name').execute();
    return rows.map((c) => ({ id: c.id, name: c.name, direction: opt(c.direction) as Direction | undefined }));
  }

  /** Сколько услуги занимают вместе. Архивные тоже: они остаются в планах и записанных визитах. */
  async minutes(trx: Trx, clinicId: string, serviceIds: string[]): Promise<number> {
    if (serviceIds.length === 0) return 0;
    const rows = await trx.selectFrom('service').select('default_minutes').where('clinic_id', '=', clinicId).where('id', 'in', serviceIds).execute();
    return rows.reduce((n, x) => n + (x.default_minutes ?? 0), 0);
  }

  /**
   * Снимок для других блоков: цену, название и состав берёт сервер, а не клиент.
   * Черновик, архивная и чужая услуга — отказ. Порядок ответа — как в запросе.
   */
  async quote(trx: Trx, clinicId: string, serviceIds: string[], onDate?: string): Promise<ServiceQuote[]> {
    if (serviceIds.length === 0) return [];
    const date = onDate ?? (await clinicToday(trx, clinicId));
    const rows = await trx
      .selectFrom('service as s')
      .select(['s.id', 's.code', 's.name', 's.default_minutes', 's.ids_kind', 's.is_consultation'])
      .select((eb) => [
        eb.selectFrom('service_price as p').select('p.price_kop').whereRef('p.service_id', '=', 's.id').where('p.valid_from', '<=', date).orderBy('p.valid_from', 'desc').limit(1).as('price'),
        sql<string[]>`array(${eb.selectFrom('service_component as c').select('c.name').whereRef('c.service_id', '=', 's.id').orderBy('c.position')})`.as('includes'),
      ])
      .where('s.clinic_id', '=', clinicId)
      .where('s.is_active', '=', true)
      .where('s.id', 'in', serviceIds)
      .execute();
    const byId = new Map(rows.map((r) => [r.id, r]));
    return serviceIds.map((id) => {
      const r = byId.get(id);
      if (!r) throw invalid('Услуги нет в действующем прейскуранте. Выберите другую.');
      if (r.price === null) throw invalid(`У услуги «${r.name}» нет цены на ${ruDate(date)}.`);
      return { id, code: r.code!, name: r.name, priceKop: r.price, minutes: r.default_minutes!, idsKind: r.ids_kind as IdsKind, isConsultation: r.is_consultation, includes: r.includes };
    });
  }

  /** Название и вид вмешательства услуг, в том числе архивных: визит мог быть записан до изменения прейскуранта. */
  async kinds(db: Db | Trx, clinicId: string, serviceIds: string[]): Promise<{ id: string; name: string; idsKind: IdsKind | null; active: boolean }[]> {
    if (serviceIds.length === 0) return [];
    const rows = await db.selectFrom('service').select(['id', 'name', 'ids_kind', 'is_active']).where('clinic_id', '=', clinicId).where('id', 'in', serviceIds).execute();
    return rows.map((r) => ({ id: r.id, name: r.name, idsKind: r.ids_kind as IdsKind | null, active: r.is_active }));
  }

  /** Виды вмешательства услуг, в том числе архивных: по ним визиту нужны ИДС. */
  async idsKinds(db: Db, serviceIds: string[]): Promise<Map<string, IdsKind>> {
    if (serviceIds.length === 0) return new Map();
    const rows = await db.selectFrom('service').select(['id', 'ids_kind']).where('id', 'in', serviceIds).where('ids_kind', 'is not', null).execute();
    return new Map(rows.map((r) => [r.id, r.ids_kind as IdsKind]));
  }

  // --------------------------------------------------------------- разделы

  createCategory(actor: Actor, input: CategoryInputDto): Promise<IdDto> {
    return this.change(actor, async (trx, log) => {
      await this.assertCategoryFree(trx, actor, input.name);
      const id = await this.insertCategory(trx, actor, input.name, input.direction);
      log.push({ id, entity: 'service_category', action: 'create', summary: `раздел «${input.name}» добавлен` });
      return { id };
    });
  }

  updateCategory(actor: Actor, id: string, input: CategoryInputDto): Promise<void> {
    return this.change(actor, async (trx, log) => {
      const before = await trx.selectFrom('service_category').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!before) throw notFound('Раздел не найден.');
      await this.assertCategoryFree(trx, actor, input.name, id);
      const after = { name: input.name, direction: input.direction ?? null };
      if (before.name === after.name && before.direction === after.direction) return;
      await trx.updateTable('service_category').set(after).where('id', '=', id).execute();
      log.push({
        id,
        entity: 'service_category',
        action: 'update',
        summary: `раздел «${before.name}» изменён`,
        diff: { name: [before.name, after.name], direction: [before.direction, after.direction] },
      });
    });
  }

  // ---------------------------------------------------------------- услуги

  createService(actor: Actor, input: ServiceInputDto): Promise<IdDto> {
    return this.change(actor, async (trx, log) => {
      await this.assertCategory(trx, actor, input.categoryId);
      const card = await this.cardOf(trx, input);
      await this.assertFree(trx, actor, card);
      const id = await this.insertService(trx, actor, card);
      log.push({ id, action: 'create', summary: `услуга «${card.name}» добавлена черновиком` });
      return { id };
    });
  }

  updateService(actor: Actor, id: string, input: UpdateServiceDto): Promise<void> {
    return this.change(actor, async (trx, log) => {
      const before = await this.service(trx, actor, id);
      if (before.version !== input.version) throw new ApiException('VERSION_CONFLICT', 'Услугу уже изменил другой сотрудник. Обновите экран.');
      if (before.archived_at) throw new ApiException('ARCHIVED', 'Услуга в архиве. Сначала верните её.');
      if (input.categoryId !== before.category_id) await this.assertCategory(trx, actor, input.categoryId);
      const after = await this.cardOf(trx, input);
      await this.assertFree(trx, actor, after, id);
      await this.saveCard(trx, before, after, log);
    });
  }

  /** Включает только заполненные услуги: одна незаполненная отменяет всё действие. */
  activate(actor: Actor, ids: string[]): Promise<void> {
    return this.change(actor, async (trx, log) => {
      const today = await clinicToday(trx, actor.clinicId);
      for (const id of ids) {
        const s = await this.service(trx, actor, id);
        if (s.is_active) continue;
        const missing = missingOf(s, await this.priceOn(trx, id, today));
        if (missing.length > 0) throw new ApiException('INCOMPLETE', `Услугу «${s.name}» нельзя включить. Не хватает: ${missing.join(', ')}.`, HttpStatus.CONFLICT, { id, missing });
        if (s.archived_at) await this.assertFree(trx, actor, s, id);
        await trx.updateTable('service').set({ is_active: true, archived_at: null, version: s.version + 1, updated_at: now }).where('id', '=', id).execute();
        log.push({ id, action: 'activate', summary: `услуга «${s.name}» ${s.archived_at ? 'возвращена из архива' : 'включена'}` });
      }
    });
  }

  /** Подписанные планы и прошлые визиты хранят снимок, архив их не меняет. */
  archive(actor: Actor, id: string): Promise<void> {
    return this.change(actor, async (trx, log) => {
      const s = await this.service(trx, actor, id);
      if (s.archived_at) throw invalid('Услуга уже в архиве.');
      await trx.updateTable('service').set({ is_active: false, archived_at: now, version: s.version + 1, updated_at: now }).where('id', '=', id).execute();
      log.push({ id, action: 'archive', summary: `услуга «${s.name}» убрана в архив` });
    });
  }

  // ------------------------------------------------------------------ цены

  setPrice(actor: Actor, id: string, input: PriceInputDto): Promise<void> {
    return this.change(actor, async (trx, log) => {
      const s = await this.service(trx, actor, id);
      if (s.archived_at) throw new ApiException('ARCHIVED', 'Услуга в архиве. Сначала верните её.');
      await this.assertNotPast(trx, actor, input.from);
      await this.savePrice(trx, actor, s, input, log);
    });
  }

  cancelPrice(actor: Actor, id: string, from: string): Promise<void> {
    return this.change(actor, async (trx, log) => {
      const s = await this.service(trx, actor, id);
      const price = await trx.selectFrom('service_price').select('price_kop').where('service_id', '=', id).where('valid_from', '=', from).executeTakeFirst();
      if (!price) throw notFound('Такой цены нет. Обновите экран.');
      if (from <= (await clinicToday(trx, actor.clinicId))) throw new ApiException('PRICE_IN_FORCE', 'Цена уже действует, отменить её нельзя. Назначьте новую.');
      await trx.deleteFrom('service_price').where('service_id', '=', id).where('valid_from', '=', from).execute();
      log.push({ id, action: 'price_cancel', summary: `«${s.name}»: отменена цена ${rub(price.price_kop)} с ${ruDate(from)}`, diff: { [from]: [price.price_kop, null] } });
    });
  }

  // ---------------------------------------------------------------- импорт

  /**
   * ПРС-03. Файл разбирает веб-клиент, сервер сверяет строки с прейскурантом. Строка находит услугу по коду,
   * а без кода — по названию. Пустая ячейка ничего не стирает. Загружается всё или ничего.
   * Новые услуги остаются черновиками: включает их управляющая.
   */
  async import(actor: Actor, input: ImportDto): Promise<ImportResultDto> {
    try {
      return await this.change(actor, async (trx, log) => {
        await this.assertNotPast(trx, actor, input.pricesFrom);
        const result = await this.importRows(trx, actor, input, log);
        if (input.dryRun) throw new DryRun(result);
        const errors = result.rows.filter((r) => r.action === 'error');
        if (errors.length > 0) throw new ApiException('IMPORT_ERRORS', `В файле ошибки, ничего не загружено. Строка ${errors[0]!.row}: ${errors[0]!.notes[0]}`, HttpStatus.UNPROCESSABLE_ENTITY, result);
        return result;
      });
    } catch (e) {
      if (e instanceof DryRun) return e.result;
      throw e;
    }
  }

  private async importRows(trx: Trx, actor: Actor, input: ImportDto, log: LogEntry[]): Promise<ImportResultDto> {
    const services = await trx.selectFrom('service').selectAll().where('clinic_id', '=', actor.clinicId).execute();
    const categories = new Map((await trx.selectFrom('service_category').selectAll().where('clinic_id', '=', actor.clinicId).execute()).map((c) => [c.name.toLowerCase(), c]));
    const newCategories: string[] = [];
    const seen = new Map<string, number>();

    const one = async (r: ImportRowDto): Promise<ImportRowResultDto> => {
      const error = (note: string): ImportRowResultDto => ({ row: r.row, name: r.name ?? r.code ?? '', action: 'error', notes: [note] });
      if (!r.name && !r.code) return error('Нет ни кода, ни названия услуги.');

      const byCode = r.code ? services.find((s) => s.code?.toLowerCase() === r.code!.toLowerCase()) : undefined;
      const byName = r.name ? services.find((s) => !s.archived_at && s.name.toLowerCase() === r.name!.toLowerCase()) : undefined;
      if (byName && byCode && byName.id !== byCode.id) return error(`Название уже у другой услуги${byName.code ? `, код ${byName.code}` : ''}.`);
      if (byName?.code && r.code && !byCode) return error(`Услуга с таким названием уже есть под кодом ${byName.code}.`);
      const found = byCode ?? byName;
      if (found?.archived_at) return error('Услуга в архиве. Сначала верните её.');
      if (!found && !r.name) return error('Кода нет в прейскуранте, а название не указано.');
      if (!found && !r.category) return error('Не указан раздел.');

      for (const key of [r.code && `код ${r.code}`, r.name && `название ${r.name}`, found && `услуга ${found.id}`]) {
        if (!key) continue;
        const first = seen.get(key.toLowerCase());
        if (first !== undefined && first !== r.row) return error(`Повтор строки ${first}.`);
        seen.set(key.toLowerCase(), r.row);
      }
      let specialtyId: string | null | undefined;
      if (r.specialty) {
        specialtyId = await this.specialtyId(trx, r.specialty);
        if (!specialtyId) return error(`Специализации «${r.specialty}» нет в справочнике.`);
      }

      const notes: string[] = [];
      let category = r.category ? categories.get(r.category.toLowerCase()) : undefined;
      if (r.category && !category) {
        const id = await this.insertCategory(trx, actor, r.category, r.direction);
        category = await trx.selectFrom('service_category').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
        categories.set(r.category.toLowerCase(), category);
        newCategories.push(r.category);
        log.push({ id, entity: 'service_category', action: 'create', summary: `раздел «${r.category}» добавлен импортом` });
      } else if (category && r.direction && r.direction !== category.direction) {
        if (category.direction) return error(`У раздела «${category.name}» уже другое направление. Меняйте его на вкладке «Разделы».`);
        await trx.updateTable('service_category').set({ direction: r.direction }).where('id', '=', category.id).execute();
        log.push({ id: category.id, entity: 'service_category', action: 'update', summary: `раздел «${category.name}»: указано направление`, diff: { direction: [null, r.direction] } });
        category.direction = r.direction;
        notes.push('направление раздела');
      }

      const before: Card | undefined = found && { ...found, includes: await this.includesOf(trx, found.id) };
      const after: Card = {
        // Регистр не считается отличием: по нему услугу и нашли.
        code: before?.code && found === byCode ? before.code : (r.code ?? before?.code ?? null),
        name: before && found === byName ? before.name : (r.name ?? before!.name),
        category_id: category?.id ?? before!.category_id,
        nmu_code: r.nmuCode ?? before?.nmu_code ?? null,
        default_minutes: r.durationMin ?? before?.default_minutes ?? null,
        ids_kind: r.idsKind ?? before?.ids_kind ?? null,
        specialty_id: specialtyId ?? before?.specialty_id ?? null,
        is_consultation: r.consultation ?? before?.is_consultation ?? false,
        summary: r.summary ?? before?.summary ?? null,
        doctor_note: r.doctorNote ?? before?.doctor_note ?? null,
        includes: r.includes?.length ? r.includes : (before?.includes ?? []),
      };

      let id: string;
      if (found) {
        id = found.id;
        notes.push(...(await this.saveCard(trx, { ...found, includes: before!.includes }, after, log)));
      } else {
        id = await this.insertService(trx, actor, after);
        log.push({ id, action: 'create', summary: `услуга «${after.name}» добавлена импортом, черновик` });
      }
      if (r.priceKop !== undefined) {
        const change = await this.savePrice(trx, actor, { id, name: after.name }, { priceKop: r.priceKop, from: input.pricesFrom }, log);
        if (change) notes.push(change);
      }
      if (!found) {
        const missing = missingOf(after, r.priceKop);
        return { row: r.row, name: after.name, action: 'create', notes: missing.length ? [`черновик, не хватает: ${missing.join(', ')}`] : ['заполнена, можно включить'] };
      }
      return { row: r.row, name: after.name, action: notes.length ? 'update' : 'same', notes };
    };

    const rows: ImportRowResultDto[] = [];
    for (const r of input.rows) rows.push(await one(r));
    return { rows, newCategories };
  }

  // ------------------------------------------------------------- внутреннее

  /**
   * Изменения прейскуранта идут по одному на клинику: проверки «код свободен» и сверка импорта
   * не должны проскочить при двух одновременных запросах. Журнал пишется последним шагом.
   */
  private change<T>(actor: Actor, fn: (trx: Trx, log: LogEntry[]) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('pricelist'), hashtext(${actor.clinicId}))`.execute(trx);
      const log: LogEntry[] = [];
      const result = await fn(trx, log);
      for (const e of log) await this.audit.write(trx, actor, { action: e.action, entity: e.entity ?? 'service', entityId: e.id, summary: e.summary, diff: e.diff });
      return result;
    });
  }

  private async rows(db: Db, clinicId: string): Promise<(PricelistServiceDto & { categoryName: string })[]> {
    const mine = db.selectFrom('service').select('id').where('clinic_id', '=', clinicId);
    const [services, components, prices, { timezone }] = await Promise.all([
      db
        .selectFrom('service as s')
        .innerJoin('service_category as c', 'c.id', 's.category_id')
        .leftJoin('specialty as sp', 'sp.id', 's.specialty_id')
        .selectAll('s')
        .select(['c.name as category', 'c.direction', 'sp.name as specialty'])
        .where('s.clinic_id', '=', clinicId)
        .orderBy('c.sort_order')
        .orderBy('c.name')
        .orderBy('s.sort_order')
        .orderBy('s.name')
        .execute(),
      db.selectFrom('service_component').select(['service_id', 'name']).where('service_id', 'in', mine).orderBy('position').execute(),
      db
        .selectFrom('service_price as p')
        .leftJoin('app_user as u', 'u.id', 'p.created_by')
        .leftJoin('employee as e', 'e.id', 'u.employee_id')
        .select(['p.service_id', 'p.price_kop', 'p.valid_from', 'e.last_name', 'e.first_name', 'e.middle_name'])
        .where('p.service_id', 'in', mine)
        .orderBy('p.valid_from', 'desc')
        .execute(),
      db.selectFrom('clinic').select('timezone').where('id', '=', clinicId).executeTakeFirstOrThrow(),
    ]);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const includes = byService(components);
    const history = byService(prices);

    return services.map((s) => {
      const own: PriceDto[] = (history.get(s.id) ?? []).map((p) => ({
        from: p.valid_from,
        priceKop: p.price_kop,
        who: p.last_name ? shortNameOf({ last_name: p.last_name, first_name: p.first_name!, middle_name: p.middle_name }) : undefined,
      }));
      const parts = (includes.get(s.id) ?? []).map((c) => c.name);
      const priceKop = own.find((p) => p.from <= today)?.priceKop;
      return {
        id: s.id,
        version: s.version,
        state: stateOf(s),
        code: opt(s.code),
        name: s.name,
        categoryId: s.category_id,
        categoryName: s.category,
        nmuCode: opt(s.nmu_code),
        durationMin: opt(s.default_minutes),
        idsKind: opt(s.ids_kind) as IdsKind | undefined,
        specialty: opt(s.specialty),
        consultation: s.is_consultation,
        summary: opt(s.summary),
        doctorNote: opt(s.doctor_note),
        includes: parts,
        priceKop,
        prices: own,
        missing: missingOf(s, priceKop),
        warnings: [!s.nmu_code && 'нет кода НМУ', parts.length === 0 && 'не заполнен состав', !s.direction && 'у раздела нет направления'].filter((x) => x !== false),
      };
    });
  }

  private async service(trx: Trx, actor: Actor, id: string): Promise<ServiceRow & { includes: string[] }> {
    const s = await trx.selectFrom('service').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!s) throw notFound('Услуга не найдена.');
    return { ...s, includes: await this.includesOf(trx, id) };
  }

  private async includesOf(trx: Trx, id: string): Promise<string[]> {
    return (await trx.selectFrom('service_component').select('name').where('service_id', '=', id).orderBy('position').execute()).map((c) => c.name);
  }

  private async priceOn(trx: Trx, id: string, date: string): Promise<number | undefined> {
    const p = await trx.selectFrom('service_price').select('price_kop').where('service_id', '=', id).where('valid_from', '<=', date).orderBy('valid_from', 'desc').limit(1).executeTakeFirst();
    return p?.price_kop;
  }

  private async specialtyId(trx: Trx, name: string): Promise<string | undefined> {
    return (await trx.selectFrom('specialty').select('id').where(sql`lower(name)`, '=', name.toLowerCase()).executeTakeFirst())?.id;
  }

  private async cardOf(trx: Trx, input: ServiceInputDto): Promise<Card> {
    const specialty_id = input.specialty ? await this.specialtyId(trx, input.specialty) : null;
    if (specialty_id === undefined) throw invalid('Выберите специализацию из справочника.');
    return {
      code: input.code ?? null,
      name: input.name,
      category_id: input.categoryId,
      nmu_code: input.nmuCode ?? null,
      default_minutes: input.durationMin ?? null,
      ids_kind: input.idsKind ?? null,
      specialty_id,
      is_consultation: input.consultation,
      summary: input.summary ?? null,
      doctor_note: input.doctorNote ?? null,
      includes: input.includes,
    };
  }

  private async insertService(trx: Trx, actor: Actor, { includes, ...values }: Card): Promise<string> {
    const { id } = await trx
      .insertInto('service')
      .values((eb) => ({
        ...values,
        clinic_id: actor.clinicId,
        sort_order: eb.selectFrom('service').select(sql<number>`coalesce(max(sort_order), 0) + 1`.as('n')).where('clinic_id', '=', actor.clinicId),
      }))
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.saveIncludes(trx, id, includes);
    return id;
  }

  /** Сохраняет отличия и возвращает их названия; без отличий версия не растёт. */
  private async saveCard(trx: Trx, before: ServiceRow & { includes: string[] }, after: Card, log: LogEntry[]): Promise<string[]> {
    const changed = (Object.keys(LABELS) as (keyof Card)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (changed.length === 0) return [];
    if (before.is_active) {
      // Цену проверили при включении, а убрать её нельзя: прошедшие цены неизменны.
      const missing = missingOf(after, 0);
      if (missing.length > 0) throw new ApiException('INCOMPLETE', `Услуга действует, эти поля нельзя очистить: ${missing.join(', ')}.`, HttpStatus.CONFLICT, { missing });
    }
    const { includes, ...values } = after;
    await trx.updateTable('service').set({ ...values, version: before.version + 1, updated_at: now }).where('id', '=', before.id).execute();
    if (changed.includes('includes')) {
      await trx.deleteFrom('service_component').where('service_id', '=', before.id).execute();
      await this.saveIncludes(trx, before.id, includes);
    }
    const labels = changed.map((k) => LABELS[k]);
    log.push({ id: before.id, action: 'update', summary: `«${before.name}», изменено: ${labels.join(', ')}`, diff: Object.fromEntries(changed.map((k) => [k, [before[k], after[k]] as [Json, Json]])) });
    return labels;
  }

  private async saveIncludes(trx: Trx, id: string, includes: string[]): Promise<void> {
    if (includes.length > 0) await trx.insertInto('service_component').values(includes.map((name, i) => ({ service_id: id, position: i + 1, name }))).execute();
  }

  /** Назначает цену с даты. Возвращает описание изменения или undefined, если на эту дату цена и так такая. */
  private async savePrice(trx: Trx, actor: Actor, s: { id: string; name: string }, { priceKop, from }: PriceInputDto, log: LogEntry[]): Promise<string | undefined> {
    const before = await this.priceOn(trx, s.id, from);
    if (before === priceKop) return undefined;
    await trx
      .insertInto('service_price')
      .values({ service_id: s.id, price_kop: priceKop, valid_from: from, created_by: actor.userId })
      .onConflict((c) => c.columns(['service_id', 'valid_from']).doUpdateSet({ price_kop: priceKop, created_by: actor.userId, created_at: now }))
      .execute();
    const text = `цена ${before === undefined ? '' : `${rub(before)} → `}${rub(priceKop)} с ${ruDate(from)}`;
    log.push({ id: s.id, action: 'price', summary: `«${s.name}»: ${text}`, diff: { [from]: [before ?? null, priceKop] } });
    return text;
  }

  private async assertNotPast(trx: Trx, actor: Actor, from: string): Promise<void> {
    if (from < (await clinicToday(trx, actor.clinicId))) throw invalid('Цену нельзя назначить задним числом: выберите сегодня или будущую дату.');
  }

  private async assertFree(trx: Trx, actor: Actor, card: Pick<Card, 'code' | 'name'>, selfId?: string): Promise<void> {
    const taken = await trx
      .selectFrom('service')
      .select(['code', 'name', 'archived_at'])
      .where('clinic_id', '=', actor.clinicId)
      .$if(Boolean(selfId), (q) => q.where('id', '<>', selfId!))
      // Код архивной услуги тоже занят: он остаётся в старых документах и отчётах.
      .where((eb) =>
        eb.or([
          eb(sql`lower(code)`, '=', card.code?.toLowerCase() ?? null),
          eb.and([eb(sql`lower(name)`, '=', card.name.toLowerCase()), eb('archived_at', 'is', null)]),
        ]),
      )
      .executeTakeFirst();
    if (!taken) return;
    const sameCode = card.code && taken.code?.toLowerCase() === card.code.toLowerCase();
    throw new ApiException('DUPLICATE', sameCode ? `Код ${card.code} уже у услуги «${taken.name}»${taken.archived_at ? ' в архиве' : ''}.` : 'Услуга с таким названием уже есть.');
  }

  private async assertCategory(trx: Trx, actor: Actor, id: string): Promise<void> {
    const c = await trx.selectFrom('service_category').select('id').where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!c) throw invalid('Выберите раздел.');
  }

  private async assertCategoryFree(trx: Trx, actor: Actor, name: string, selfId?: string): Promise<void> {
    const taken = await trx
      .selectFrom('service_category')
      .select('id')
      .where('clinic_id', '=', actor.clinicId)
      .where(sql`lower(name)`, '=', name.toLowerCase())
      .$if(Boolean(selfId), (q) => q.where('id', '<>', selfId!))
      .executeTakeFirst();
    if (taken) throw new ApiException('DUPLICATE', 'Такой раздел уже есть.');
  }

  private async insertCategory(trx: Trx, actor: Actor, name: string, direction?: Direction): Promise<string> {
    const { id } = await trx
      .insertInto('service_category')
      .values((eb) => ({
        clinic_id: actor.clinicId,
        name,
        direction: direction ?? null,
        sort_order: eb.selectFrom('service_category').select(sql<number>`coalesce(max(sort_order), 0) + 1`.as('n')).where('clinic_id', '=', actor.clinicId),
      }))
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }
}
