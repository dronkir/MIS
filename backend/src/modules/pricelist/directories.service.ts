import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { CancelReasonDto, CancelReasonInputDto, DiagnosisDto, Icd10ImportDto, Icd10ResultDto, LeadSourceDto, LeadSourceInputDto } from './directories.dto';
import type { IdDto } from './pricelist.dto';

/** ДНВ-03: раздел K00–K14 и четыре кода из других классов. Остальное стоматологу не показываем. */
export const DENTAL_ICD10 = /^(K0\d|K1[0-4])(\.\d)?$|^(Z01\.2|Z46\.3|S02\.5|S03\.2)$/;

type ListTable = 'waitlist_task_type' | 'waitlist_remove_reason';
const LIST_LABEL: Record<ListTable, string> = { waitlist_task_type: 'тип задачи листа ожидания', waitlist_remove_reason: 'причина снятия с листа ожидания' };

/**
 * Справочники АДМ-02: причины отмен и переносов, источники записи, МКБ-10. Общие для всех филиалов.
 * Значения не удаляются и не переименовываются: на них ссылается история визитов.
 */
@Injectable()
export class DirectoriesService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async cancelReasons(): Promise<CancelReasonDto[]> {
    const rows = await this.db.selectFrom('cancel_reason').selectAll().orderBy('sort_order').orderBy('name').execute();
    return rows.map((r) => ({ id: r.id, name: r.name, active: r.is_active, forCancel: r.for_cancel, forReschedule: r.for_reschedule }));
  }

  async leadSources(): Promise<LeadSourceDto[]> {
    const rows = await this.db.selectFrom('lead_source').selectAll().orderBy('sort_order').orderBy('name').execute();
    return rows.map((r) => ({ id: r.id, name: r.name, active: r.is_active }));
  }

  /** Справочники листа ожидания: типы задач и причины снятия. */
  async waitlistList(table: ListTable): Promise<LeadSourceDto[]> {
    const rows = await this.db.selectFrom(table).selectAll().orderBy('sort_order').orderBy('name').execute();
    return rows.map((r) => ({ id: r.id, name: r.name, active: r.is_active }));
  }

  /** Только то, что можно поставить диагнозом: рубрика с подрубриками не выбирается. */
  async icd10(): Promise<DiagnosisDto[]> {
    return this.db.selectFrom('icd10').select(['code', 'title as name']).where('is_leaf', '=', true).where('is_active', '=', true).orderBy('code').execute();
  }

  // ------------------------------------------------ для блоков «Запись» и «План и приём»

  /** Причина из списка на экране → id. Выключенную и чужую для действия причину не принимает. */
  async cancelReasonId(trx: Trx, name: string, action: 'cancel' | 'reschedule'): Promise<string> {
    const r = await trx
      .selectFrom('cancel_reason')
      .select('id')
      .where('name', '=', name)
      .where('is_active', '=', true)
      .where(action === 'cancel' ? 'for_cancel' : 'for_reschedule', '=', true)
      .executeTakeFirst();
    if (!r) throw invalid('Выберите причину из списка.');
    return r.id;
  }

  /** Пациент сам попросил отменить визит. Берётся по коду: правило не зависит от того, показана ли причина в списке. */
  async patientRequestReasonId(trx: Trx): Promise<string> {
    return (await trx.selectFrom('cancel_reason').select('id').where('code', '=', 'patient_request').executeTakeFirstOrThrow()).id;
  }

  async leadSourceId(trx: Trx, name: string): Promise<string> {
    const r = await trx.selectFrom('lead_source').select('id').where('name', '=', name).where('is_active', '=', true).executeTakeFirst();
    if (!r) throw invalid('Выберите источник из списка.');
    return r.id;
  }

  async waitlistTaskTypeId(trx: Trx, name: string): Promise<string> {
    const r = await trx.selectFrom('waitlist_task_type').select('id').where('name', '=', name).where('is_active', '=', true).executeTakeFirst();
    if (!r) throw invalid('Выберите тип задачи из списка.');
    return r.id;
  }

  async waitlistRemoveReason(trx: Trx, name: string): Promise<{ id: string; code: string; name: string }> {
    const r = await trx.selectFrom('waitlist_remove_reason').select(['id', 'code', 'name']).where('name', '=', name).where('is_active', '=', true).executeTakeFirst();
    if (!r) throw invalid('Выберите причину из списка.');
    return r;
  }

  /** Коды → названия из справочника. Рубрику с подрубриками и выключенный код не принимает. */
  async diagnosisNames(db: Db | Trx, codes: string[]): Promise<Map<string, string>> {
    if (codes.length === 0) return new Map();
    const rows = await db.selectFrom('icd10').select(['code', 'title']).where('code', 'in', codes).where('is_leaf', '=', true).where('is_active', '=', true).execute();
    const names = new Map(rows.map((r) => [r.code, r.title]));
    const unknown = codes.find((c) => !names.has(c));
    if (unknown) throw invalid(`Диагноза ${unknown} нет в справочнике МКБ-10. Выберите из списка.`);
    return names;
  }

  // ------------------------------------------------------------- изменения

  addCancelReason(actor: Actor, input: CancelReasonInputDto): Promise<IdDto> {
    if (!input.forCancel && !input.forReschedule) throw invalid('Отметьте, где показывать причину: при отмене или при переносе.');
    return this.change(async (trx) => {
      await this.assertNew(trx, 'cancel_reason', input.name);
      const r = await trx
        .insertInto('cancel_reason')
        // «Другое» всегда последнее (100), новые причины встают перед ним.
        .values({ code: sql<string>`'custom_' || gen_random_uuid()`, name: input.name, for_cancel: input.forCancel, for_reschedule: input.forReschedule, sort_order: 50 })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.log(trx, actor, 'cancel_reason', r.id, 'create', `причина «${input.name}» добавлена`);
      return r;
    });
  }

  addLeadSource(actor: Actor, input: LeadSourceInputDto): Promise<IdDto> {
    return this.change(async (trx) => {
      await this.assertNew(trx, 'lead_source', input.name);
      const r = await trx
        .insertInto('lead_source')
        .values({ code: sql<string>`'custom_' || gen_random_uuid()`, name: input.name, sort_order: 50 })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.log(trx, actor, 'lead_source', r.id, 'create', `источник «${input.name}» добавлен`);
      return r;
    });
  }

  setCancelReasonActive(actor: Actor, id: string, active: boolean): Promise<void> {
    return this.change(async (trx) => {
      const r = await trx.updateTable('cancel_reason').set({ is_active: active }).where('id', '=', id).returning('name').executeTakeFirst();
      if (!r) throw notFound('Причина не найдена.');
      const left = await trx.selectFrom('cancel_reason').select(['for_cancel', 'for_reschedule']).where('is_active', '=', true).execute();
      if (!left.some((x) => x.for_cancel) || !left.some((x) => x.for_reschedule)) {
        throw new ApiException('LAST_VALUE', 'Причина обязательна, поэтому хотя бы одна должна остаться и для отмены, и для переноса.');
      }
      await this.log(trx, actor, 'cancel_reason', id, 'update', `причина «${r.name}» ${active ? 'включена' : 'выключена'}`);
    });
  }

  setLeadSourceActive(actor: Actor, id: string, active: boolean): Promise<void> {
    return this.change(async (trx) => {
      const r = await trx.updateTable('lead_source').set({ is_active: active }).where('id', '=', id).returning('name').executeTakeFirst();
      if (!r) throw notFound('Источник не найден.');
      if (!(await trx.selectFrom('lead_source').select('id').where('is_active', '=', true).executeTakeFirst())) {
        throw new ApiException('LAST_VALUE', 'Хотя бы один источник должен остаться.');
      }
      await this.log(trx, actor, 'lead_source', id, 'update', `источник «${r.name}» ${active ? 'включён' : 'выключен'}`);
    });
  }

  addWaitlistValue(actor: Actor, table: ListTable, name: string): Promise<IdDto> {
    return this.change(async (trx) => {
      await this.assertNew(trx, table, name);
      const r = await trx
        .insertInto(table)
        .values({ code: sql<string>`'custom_' || gen_random_uuid()`, name, sort_order: 50 })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.log(trx, actor, table, r.id, 'create', `${LIST_LABEL[table]} «${name}»: добавлено`);
      return r;
    });
  }

  setWaitlistValueActive(actor: Actor, table: ListTable, id: string, active: boolean): Promise<void> {
    return this.change(async (trx) => {
      const r = await trx.updateTable(table).set({ is_active: active }).where('id', '=', id).returning('name').executeTakeFirst();
      if (!r) throw notFound('Значение не найдено.');
      if (!(await trx.selectFrom(table).select('id').where('is_active', '=', true).executeTakeFirst())) {
        throw new ApiException('LAST_VALUE', 'Хотя бы одно значение должно остаться: без него задачу не внести и не снять.');
      }
      await this.log(trx, actor, table, id, 'update', `${LIST_LABEL[table]} «${r.name}»: ${active ? 'включено' : 'выключено'}`);
    });
  }

  /**
   * Коды из официального файла НСИ Минздрава (OID 1.2.643.5.1.13.13.11.1005). Загружается только стоматологический
   * раздел. Кода нет в файле — остаётся как есть: на него могут ссылаться закрытые приёмы.
   */
  importIcd10(actor: Actor, input: Icd10ImportDto): Promise<Icd10ResultDto> {
    const rows = new Map(input.rows.map((r) => [r.code, r]));
    if (rows.size !== input.rows.length) throw invalid('В файле МКБ-10 повторяются коды.');
    const foreign = input.rows.find((r) => !DENTAL_ICD10.test(r.code));
    if (foreign) throw invalid(`Код ${foreign.code} не из стоматологического раздела.`);

    return this.change(async (trx) => {
      const before = new Map((await trx.selectFrom('icd10').selectAll().execute()).map((r) => [r.code, r]));
      const known = (code: string) => before.has(code) || rows.has(code);
      let added = 0;
      let changed = 0;
      // Рубрика раньше подрубрик: на неё ссылается parent_code.
      for (const r of [...rows.values()].sort((a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code))) {
        const parent = r.code.slice(0, 3);
        const values = { title: r.name, is_active: r.active ?? true, parent_code: parent !== r.code && known(parent) ? parent : null };
        const old = before.get(r.code);
        if (!old) {
          await trx.insertInto('icd10').values({ code: r.code, ...values }).execute();
          added++;
        } else if (old.title !== values.title || old.is_active !== values.is_active || old.parent_code !== values.parent_code) {
          await trx.updateTable('icd10').set(values).where('code', '=', r.code).execute();
          changed++;
        }
      }
      await sql`UPDATE icd10 i SET is_leaf = NOT EXISTS (SELECT 1 FROM icd10 c WHERE c.parent_code = i.code)`.execute(trx);
      const { available } = await trx.selectFrom('icd10').select((eb) => eb.fn.countAll<number>().as('available')).where('is_leaf', '=', true).where('is_active', '=', true).executeTakeFirstOrThrow();
      if (added + changed > 0) await this.log(trx, actor, 'icd10', undefined, 'import', `МКБ-10: добавлено ${added}, изменено ${changed}`);
      return { available, added, changed };
    });
  }

  // ------------------------------------------------------------- внутреннее

  private change<T>(fn: (trx: Trx) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('directories'))`.execute(trx);
      return fn(trx);
    });
  }

  private log(trx: Trx, actor: Actor, entity: string, entityId: string | undefined, action: string, summary: string) {
    return this.audit.write(trx, actor, { action, entity, entityId, summary });
  }

  private async assertNew(trx: Trx, table: 'cancel_reason' | 'lead_source' | ListTable, name: string): Promise<void> {
    const twin = await trx.selectFrom(table).select('is_active').where(sql`lower(name)`, '=', name.toLowerCase()).executeTakeFirst();
    if (twin) throw new ApiException('DUPLICATE', twin.is_active ? 'Такое значение уже есть.' : 'Такое значение есть среди выключенных: включите его.');
  }
}
