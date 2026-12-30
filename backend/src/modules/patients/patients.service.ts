import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday, localDateTime, normalizePhone, shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, type Author, byPatient, can, type ClinicScope, type Visitor } from '../auth/actor';
import type { Permission } from '../auth/permissions';
import { VisitsReader } from '../schedule/visits.reader';
import { documentKind, type Passport, PatientReader, type PatientRow, whoOf } from './patient-reader';
import { TimelineSources } from './timeline-sources';
import type {
  MarkDocumentDto,
  MarkerCode,
  MarkerTypeDto,
  NewPatientDto,
  PatientDto,
  PatientListItemDto,
  PatientSummaryDto,
  SignedKind,
  TimelineEventDto,
  UpdatePatientDto,
} from './patients.dto';

const SEARCH_LIMIT = 50;
const now = sql<Date>`now()`;

export const DOC_LABEL: Record<SignedKind | 'health_form', string> = {
  contract: 'Договор на платные медицинские услуги',
  pd_consent: 'Согласие на обработку персональных данных',
  reminders_consent: 'Согласие на напоминания (SMS, MAX)',
  health_form: 'Анкета здоровья',
  ids_therapy: 'ИДС: осмотр, консультация, терапия',
  ids_endo: 'ИДС: эндодонтия',
  ids_ortho: 'ИДС: ортопедия',
  ids_surgery: 'ИДС: хирургия',
  ids_hygiene: 'ИДС: профгигиена',
};

const FIELD_LABEL = {
  last_name: 'фамилия',
  first_name: 'имя',
  middle_name: 'отчество',
  birth_date: 'дата рождения',
  sex: 'пол',
  phone: 'телефон',
  email: 'почта',
  address: 'адрес',
  passport: 'паспорт',
  inn: 'ИНН',
} as const satisfies Partial<Record<keyof PatientRow, string>>;
/** Номера документов в неизменяемый журнал не копируем: в нём остаётся только факт изменения. */
const SECRET = new Set<string>(['passport', 'inn']);

/** Карточка, маркеры, жалобы и документы (ПАЦ-01…06). Ничего не удаляется. */
@Injectable()
export class PatientsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly reader: PatientReader,
    private readonly sources: TimelineSources,
    private readonly visits: VisitsReader,
  ) {}

  // ---------------------------------------------------------------- чтение

  async search(actor: Actor, q: string): Promise<PatientListItemDto[]> {
    const ids = await this.reader.searchIds(actor, q, SEARCH_LIMIT);
    const briefs = await this.reader.briefs(actor, ids);
    return ids.map((id) => {
      const { fullName, phone, birthDate, debtKop, advanceKop, cardNo, markers, activeComplaint } = briefs.get(id)!;
      return { id, fullName, phone, birthDate, debtKop, advanceKop, cardNo, markers, activeComplaint };
    });
  }

  async summary(actor: Actor, id: string): Promise<PatientSummaryDto> {
    const row = await this.reader.row(this.db, actor, id);
    await this.logView(actor, id);
    const brief = (await this.reader.briefs(actor, [id])).get(id)!;
    const [patient, submission] = await Promise.all([this.reader.card(actor, row, brief), can(actor, 'patient.edit') ? this.reader.pendingSubmission(id) : undefined]);
    // Врач видит, что пациент прислал новые контакты, но не сами контакты.
    if (submission && !can(actor, 'patient.contacts.view')) submission.data = { ...submission.data, ...(submission.data.phone && { phone: '•••' }), ...(submission.data.email && { email: '•••' }) };
    return { patient, submission, markers: brief.markers, hasMedicalAlert: brief.hasMedicalAlert, debtKop: brief.debtKop, advanceKop: brief.advanceKop };
  }

  /** ПАЦ-06. Документы и переносы визитов. Остальное добавляют другие блоки через TimelineSources. */
  async timeline(actor: Actor, id: string): Promise<TimelineEventDto[]> {
    await this.reader.row(this.db, actor, id);
    await this.logView(actor, id);
    const [signings, forms, other, moves, { timezone }] = await Promise.all([
      this.reader.signings(id),
      this.reader.healthFormFacts(id),
      this.sources.events(actor, id),
      this.visits.moves(this.db, { patientId: id }),
      this.db.selectFrom('clinic').select('timezone').where('id', '=', actor.clinicId).executeTakeFirstOrThrow(),
    ]);
    const names = await staffNames(this.db, moves.map((m) => m.by));
    const when = (d: Date) => localDateTime(d, timezone);
    const events: TimelineEventDto[] = [
      ...signings.map((d) => ({
        id: `d-${d.id}`,
        at: d.signed_at!.toISOString(),
        type: 'document' as const,
        text: `${DOC_LABEL[documentKind(d)]} · подписан, ${(d.scan_marked_at ?? d.file_id) ? 'скан' : 'скана нет'}`,
        who: whoOf(d) ?? byPatient(d.signature_kind) ?? 'Система',
      })),
      ...forms.map((h) => ({ id: `h-${h.id}`, at: h.filled_at.toISOString(), type: 'document' as const, text: `${DOC_LABEL.health_form} · заполнена`, who: whoOf(h) ?? 'Пациент' })),
      ...other,
      ...moves.map((m) => ({
        id: `m-${m.id}`,
        at: m.at.toISOString(),
        type: 'visit' as const,
        text: `Перенесён с ${when(m.from)} на ${when(m.to)} · причина: ${m.reason.toLowerCase()}`,
        who: (m.by && names.get(m.by)) || byPatient(m.channel) || 'Система',
        muted: true,
      })),
    ];
    return events.sort((a, b) => b.at.localeCompare(a.at));
  }

  async markerTypes(): Promise<MarkerTypeDto[]> {
    const rows = await this.db.selectFrom('marker_type').selectAll().orderBy('sort_order').execute();
    return rows.map((m) => ({ code: m.code as MarkerCode, label: m.label, short: m.short, tone: m.tone as MarkerTypeDto['tone'], system: m.is_system }));
  }

  // --------------------------------------------------------------- карточка

  create(actor: Actor, input: NewPatientDto): Promise<PatientDto> {
    return this.db
      .transaction()
      .execute(async (trx) => {
        const phone = phoneOf(input.phone);
        await this.checkBirthDate(trx, actor, input.birthDate);
        // Двое сотрудников одновременно заводят одного человека: второй должен увидеть карточку первого.
        await sql`SELECT pg_advisory_xact_lock(hashtext('patient-create'), hashtext(${actor.clinicId}))`.execute(trx);
        const twin = await this.findTwin(trx, actor, { ...input, phone });
        if (twin && !input.force) {
          throw new ApiException('POSSIBLE_DUPLICATE', twin.samePhone ? 'Этот телефон уже есть у другого пациента.' : 'Пациент с таким ФИО и датой рождения уже есть.', HttpStatus.CONFLICT, {
            patientId: twin.id,
            name: shortNameOf(twin),
            birthDate: twin.birth_date.split('-').reverse().join('.'),
            reason: twin.samePhone ? 'phone' : 'person',
          });
        }
        const { id } = await trx
          .insertInto('patient')
          .values({ clinic_id: actor.clinicId, last_name: input.lastName, first_name: input.firstName, middle_name: input.middleName ?? null, birth_date: input.birthDate, phone })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.log(trx, actor, id, 'create', twin ? 'карточка создана, предупреждение о дубле отклонено' : 'карточка создана', twin && { duplicate_of: [null, twin.id] });
        return id;
      })
      .then(async (id) => {
        const row = await this.reader.row(this.db, actor, id);
        return this.reader.card(actor, row, (await this.reader.briefs(actor, [id])).get(id)!);
      });
  }

  /**
   * ЛК-01. Пациент завёл карточку сам. Тот же телефон, имя и дата рождения — это он и есть, вторую не создаём.
   * О совпадении с карточкой на другом номере пациенту не говорим: это чужая тайна. Сотрудник увидит его в журнале.
   */
  async createByPatient(trx: Trx, by: Visitor, input: Omit<NewPatientDto, 'force'> & { representative?: string; reminders: boolean; sourceId: string }): Promise<{ id: string; isNew: boolean }> {
    const phone = phoneOf(input.phone);
    await this.checkBirthDate(trx, by, input.birthDate);
    await sql`SELECT pg_advisory_xact_lock(hashtext('patient-create'), hashtext(${by.clinicId}))`.execute(trx);
    const twin = await this.findTwin(trx, by, { ...input, phone }, true);
    if (twin?.samePhone) return { id: twin.id, isNew: false };
    const { id } = await trx
      .insertInto('patient')
      .values({
        clinic_id: by.clinicId,
        last_name: input.lastName,
        first_name: input.firstName,
        middle_name: input.middleName ?? null,
        birth_date: input.birthDate,
        phone,
        source_id: input.sourceId,
        ...(input.reminders && { notify_channel: 'sms' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    // Документ представителя администратор впишет на приёме.
    if (input.representative) await trx.insertInto('patient_guardian').values({ patient_id: id, full_name: input.representative, document: '' }).execute();
    if (input.reminders) await trx.insertInto('patient_document').values({ patient_id: id, kind: 'reminders_consent', signed_at: now, signature_kind: by.channel }).execute();
    await this.log(trx, by, id, 'create', `карточка создана: ${byPatient(by.channel)}${twin ? ', возможный дубль' : ''}`, twin && { duplicate_of: [null, twin.id] });
    return { id, isNew: true };
  }

  /** ПРЛ. Отказ отзывает согласие на напоминания, включение даёт его заново. */
  async setRemindersByPatient(trx: Trx, by: Visitor, id: string, on: boolean): Promise<void> {
    const p = await this.reader.row(trx, by, id, true);
    if (on === (p.notify_channel !== 'none')) return;
    await trx
      .updateTable('patient')
      .set({ notify_channel: on ? 'sms' : 'none', notify_opt_out_at: on ? null : now, updated_at: now })
      .where('id', '=', id)
      .execute();
    if (on) await trx.insertInto('patient_document').values({ patient_id: id, kind: 'reminders_consent', signed_at: now, signature_kind: by.channel }).execute();
    await this.log(trx, by, id, 'update', `${on ? 'согласие на напоминания дано' : 'согласие на напоминания отозвано'}: ${byPatient(by.channel)}`);
  }

  update(actor: Actor, id: string, input: UpdatePatientDto): Promise<void> {
    if (input.phone !== undefined || input.email !== undefined) this.require(actor, 'patient.contacts.view');
    return this.change(actor, id, (trx, p) => this.applyData(trx, actor, p, input, 'изменено'));
  }

  /** Меняет только переданные поля. Нужен и карточке, и проверке данных от пациента. */
  async applyData(trx: Trx, actor: Actor, p: PatientRow, input: UpdatePatientDto, verb: string): Promise<void> {
    if (input.birthDate !== undefined) await this.checkBirthDate(trx, actor, input.birthDate);
    const text = (v: string | undefined) => (v === undefined ? undefined : v || null);
    const old = (p.passport ?? {}) as Passport;
    const passport: Passport | undefined =
      input.passport === undefined && input.passportIssued === undefined
        ? undefined
        : { number: (input.passport ?? old.number) || undefined, issued: (input.passportIssued ?? old.issued) || undefined };
    const next = {
      last_name: input.lastName,
      first_name: input.firstName,
      middle_name: text(input.middleName),
      birth_date: input.birthDate,
      sex: input.sex === undefined ? undefined : { М: 'M', Ж: 'F', '': null }[input.sex],
      phone: input.phone === undefined ? undefined : phoneOf(input.phone),
      email: text(input.email),
      address: text(input.address),
      passport: passport && (passport.number || passport.issued ? passport : null),
      inn: text(input.inn),
    };
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const before = { ...p, passport: p.passport && { number: old.number, issued: old.issued } };
    const changed = (Object.keys(FIELD_LABEL) as (keyof typeof FIELD_LABEL)[]).filter((k) => next[k] !== undefined && !same(next[k], before[k]));
    const guardianChanged = await this.setGuardian(trx, actor, p.id, input.representative);
    if (changed.length === 0 && !guardianChanged) return;

    if (changed.length > 0) {
      const set = Object.fromEntries(changed.map((k) => [k, k === 'passport' && next.passport ? JSON.stringify(next.passport) : next[k]]));
      await trx.updateTable('patient').set({ ...set, updated_at: now }).where('id', '=', p.id).execute();
    }
    const diff = Object.fromEntries(changed.filter((k) => !SECRET.has(k)).map((k) => [k, [p[k] as string | null, next[k] as string | null] as [string | null, string | null]]));
    const names = [...changed.map((k) => FIELD_LABEL[k]), ...(guardianChanged ? ['законный представитель'] : [])];
    await this.log(trx, actor, p.id, 'update', `${verb}: ${names.join(', ')}`, diff);
  }

  async setMarkers(actor: Actor, id: string, markers: MarkerCode[]): Promise<void> {
    // Врач и ассистент правят данные и документы, но не маркеры: их ставит тот, кто ведёт запись.
    this.require(actor, 'appointment.manage');
    return this.change(actor, id, async (trx) => {
      const types = await trx.selectFrom('marker_type').select(['code', 'label', 'is_system']).orderBy('sort_order').execute();
      if (types.some((t) => t.is_system && markers.includes(t.code as MarkerCode))) throw invalid('Системный маркер ставит только система.');
      const before = (await trx.selectFrom('patient_marker').select('code').where('patient_id', '=', id).execute()).map((m) => m.code).sort();
      const after = [...markers].sort();
      if (before.join() === after.join()) return;
      await trx.deleteFrom('patient_marker').where('patient_id', '=', id).execute();
      if (after.length > 0) await trx.insertInto('patient_marker').values(after.map((code) => ({ patient_id: id, code }))).execute();
      const labels = types.filter((t) => after.includes(t.code as MarkerCode)).map((t) => t.label);
      await this.log(trx, actor, id, 'update', `маркеры: ${labels.join(', ') || 'нет'}`, { markers: [before, after] });
    });
  }

  // ----------------------------------------------------------------- жалобы

  addComplaint(actor: Actor, id: string, text: string): Promise<PatientDto['complaints'][number]> {
    this.requireComplaintAccess(actor);
    return this.change(actor, id, (trx) => this.insertComplaint(trx, actor, id, text));
  }

  /** Для блока «Запись»: жалоба сохраняется вместе с визитом и закроется вместе с приёмом. */
  async insertComplaint(trx: Trx, actor: Author, patientId: string, text: string, appointmentId?: string): Promise<PatientDto['complaints'][number]> {
    const c = await trx
      .insertInto('patient_complaint')
      .values({ patient_id: patientId, text, appointment_id: appointmentId, created_by: actor.userId, channel: actor.userId === undefined ? actor.channel : null })
      .returning(['id', 'created_at'])
      .executeTakeFirstOrThrow();
    // Текст жалобы — сведение о здоровье, в журнал идёт только факт.
    await this.log(trx, actor, patientId, 'create', 'добавлена жалоба', undefined, c.id);
    return { id: c.id, text, status: 'active', createdAt: c.created_at.toISOString(), createdBy: actor.userId === undefined ? byPatient(actor.channel)! : actor.name, appointmentId };
  }

  /** Для блока «Запись»: жалоба, принятая раньше (по телефону, в листе ожидания), закроется приёмом, на который записали. */
  async attachComplaint(trx: Trx, patientId: string, appointmentId: string): Promise<void> {
    await trx
      .updateTable('patient_complaint')
      .set({ appointment_id: appointmentId })
      .where('id', '=', (eb) =>
        eb.selectFrom('patient_complaint').select('id').where('patient_id', '=', patientId).where('resolved_at', 'is', null).where('appointment_id', 'is', null).orderBy('created_at', 'desc').limit(1),
      )
      .execute();
  }

  /** Визит не состоялся: его жалоба ждёт следующего. */
  async releaseComplaints(trx: Trx, appointmentId: string): Promise<void> {
    await trx.updateTable('patient_complaint').set({ appointment_id: null }).where('appointment_id', '=', appointmentId).where('resolved_at', 'is', null).execute();
  }

  resolveComplaint(actor: Actor, id: string, complaintId: string, reason: string): Promise<void> {
    this.requireComplaintAccess(actor);
    return this.change(actor, id, async (trx) => {
      const c = await trx.selectFrom('patient_complaint').select('resolved_at').where('id', '=', complaintId).where('patient_id', '=', id).executeTakeFirst();
      if (!c) throw notFound('Жалоба не найдена.');
      if (c.resolved_at) throw new ApiException('INVALID_STATUS', 'Жалоба уже закрыта.');
      await trx.updateTable('patient_complaint').set({ resolved_at: now, resolved_by: actor.userId, resolve_reason: reason }).where('id', '=', complaintId).execute();
      await this.log(trx, actor, id, 'update', 'жалоба закрыта', undefined, complaintId);
    });
  }

  /** С чем пациент записался: черновик поля «Жалобы» для врача. */
  async visitComplaint(db: Db | Trx, appointmentId: string): Promise<string> {
    const c = await db.selectFrom('patient_complaint').select('text').where('appointment_id', '=', appointmentId).where('resolved_at', 'is', null).orderBy('created_at', 'desc').executeTakeFirst();
    return c?.text ?? '';
  }

  /** Жалобы визита закрываются вместе с приёмом, в его транзакции. */
  async resolveVisitComplaints(trx: Trx, actor: Actor, patientId: string, appointmentId: string, reason: string): Promise<void> {
    const closed = await trx
      .updateTable('patient_complaint')
      .set({ resolved_at: now, resolved_by: actor.userId, resolve_reason: reason })
      .where('patient_id', '=', patientId)
      .where('appointment_id', '=', appointmentId)
      .where('resolved_at', 'is', null)
      .returning('id')
      .execute();
    for (const c of closed) await this.log(trx, actor, patientId, 'update', 'жалоба закрыта вместе с приёмом', undefined, c.id);
  }

  // -------------------------------------------------------------- документы

  markDocument(actor: Actor, id: string, { kind, action }: MarkDocumentDto): Promise<void> {
    const isIds = kind.startsWith('ids_');
    // ИДС подписывается у врача после разъяснения (ст. 20 323-ФЗ), остальное — на ресепшене.
    this.require(actor, isIds && action === 'sign' ? 'consent.ids.sign' : 'patient.edit');
    const stored = isIds ? { kind: 'ids', ids_kind: kind.slice(4) } : { kind, ids_kind: null };
    return this.change(actor, id, async (trx, p) => {
      const last = await trx
        .selectFrom('patient_document as d')
        .innerJoin('clinic as c', (j) => j.on('c.id', '=', actor.clinicId))
        .select(['d.id', 'd.scan_marked_at', sql<boolean>`(d.signed_at AT TIME ZONE c.timezone)::date = (now() AT TIME ZONE c.timezone)::date`.as('today')])
        .where('d.patient_id', '=', id)
        .where('d.kind', '=', stored.kind)
        .where('d.ids_kind', 'is not distinct from', stored.ids_kind)
        .where('d.signed_at', 'is not', null)
        .where('d.deleted_at', 'is', null)
        .orderBy('d.signed_at', 'desc')
        .executeTakeFirst();

      if (action === 'scan') {
        if (!last) throw new ApiException('INVALID_STATUS', 'Сначала отметьте, что документ подписан.');
        if (last.scan_marked_at) return;
        await trx.updateTable('patient_document').set({ scan_marked_at: now, scan_marked_by: actor.userId }).where('id', '=', last.id).execute();
        await this.log(trx, actor, id, 'update', `${DOC_LABEL[kind]}: отмечен скан`, undefined, last.id);
        return;
      }
      // Двойной клик или второй сотрудник: сегодняшняя подпись уже есть.
      if (last?.today && !(kind === 'reminders_consent' && p.notify_channel === 'none')) return;
      const doc = await trx
        .insertInto('patient_document')
        .values({ patient_id: id, ...stored, signed_at: now, created_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (kind === 'reminders_consent') {
        await trx
          .updateTable('patient')
          .set({ notify_opt_out_at: null, ...(p.notify_channel === 'none' && { notify_channel: 'sms' }), updated_at: now })
          .where('id', '=', id)
          .execute();
      }
      await this.log(trx, actor, id, 'create', `${DOC_LABEL[kind]}: подписан`, undefined, doc.id);
    });
  }

  // ----------------------------------------------------------- напоминания

  /** НПМ-06: пациент отказался от сообщений на ресепшене. Вернуть их можно только новой подписью. */
  stopReminders(actor: Actor, id: string): Promise<void> {
    return this.change(actor, id, async (trx, p) => {
      if (p.notify_channel === 'none') return;
      await trx.updateTable('patient').set({ notify_channel: 'none', notify_opt_out_at: now, updated_at: now }).where('id', '=', id).execute();
      await this.log(trx, actor, id, 'update', 'согласие на напоминания отозвано');
    });
  }

  /** Ответ «СТОП»: отписываются все пациенты с этим номером. Возвращает, сколько их. */
  stopRemindersByPhone(phone: string): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .updateTable('patient')
        .set({ notify_channel: 'none', notify_opt_out_at: now, updated_at: now })
        .where('phone', '=', phone)
        .where('notify_channel', '<>', 'none')
        .returning('id')
        .execute();
      for (const { id } of rows) await this.audit.write(trx, {}, { action: 'update', entity: 'patient', entityId: id, patientId: id, summary: 'пациент отказался от напоминаний ответом «СТОП»' });
      return rows.length;
    });
  }

  // ------------------------------------------------------------- внутреннее

  /** Изменения одной карточки идут по очереди: строка пациента заблокирована до конца транзакции. */
  change<T>(actor: Actor, id: string, fn: (trx: Trx, p: PatientRow) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => fn(trx, await this.reader.row(trx, actor, id, true)));
  }

  log(trx: Trx, actor: Author, patientId: string, action: string, summary: string, diff?: Parameters<AuditService['write']>[2]['diff'], entityId = patientId): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'patient', entityId, patientId, summary, diff });
  }

  /** Открыта карточка или её часть: формула, планы. */
  logView(actor: Actor, patientId: string): Promise<void> {
    return this.audit.viewed(actor, { entity: 'patient', entityId: patientId, patientId, summary: can(actor, 'patient.medical.view') ? 'открыта карточка с медданными' : 'открыта карточка' });
  }

  private require(actor: Actor, ...anyOf: Permission[]): void {
    if (!anyOf.some((p) => can(actor, p))) throw new ApiException('PERMISSION_DENIED', 'Недостаточно прав для этого действия.', HttpStatus.FORBIDDEN);
  }

  /** Жалобу записывает тот, кто записывает пациента или ведёт приём. Ассистент только смотрит (решение 22.12). */
  private requireComplaintAccess(actor: Actor): void {
    this.require(actor, 'appointment.create', 'encounter.edit');
  }

  private async setGuardian(trx: Trx, actor: Actor, patientId: string, next: { fullName: string; document: string } | null | undefined): Promise<boolean> {
    if (next === undefined) return false;
    const old = await trx.selectFrom('patient_guardian').select(['id', 'full_name', 'document']).where('patient_id', '=', patientId).where('deleted_at', 'is', null).executeTakeFirst();
    if (next === null ? !old : old?.full_name === next.fullName && old.document === next.document) return false;
    if (old) await trx.updateTable('patient_guardian').set({ deleted_at: now }).where('id', '=', old.id).execute();
    if (next) await trx.insertInto('patient_guardian').values({ patient_id: patientId, full_name: next.fullName, document: next.document, created_by: actor.userId }).execute();
    return true;
  }

  /** ПАЦ-01: тот же телефон или то же ФИ с датой рождения. */
  private async findTwin(trx: Trx, actor: ClinicScope, p: { lastName: string; firstName: string; birthDate: string; phone: string }, personOnly = false) {
    const key = (v: string) => v.toLowerCase().replaceAll('ё', 'е');
    const samePerson = sql<boolean>`(replace(lower(last_name), 'ё', 'е') = ${key(p.lastName)} AND replace(lower(first_name), 'ё', 'е') = ${key(p.firstName)} AND birth_date = ${p.birthDate}::date)`;
    return trx
      .selectFrom('patient')
      .select(['id', 'last_name', 'first_name', 'middle_name', 'birth_date', sql<boolean>`phone = ${p.phone}`.as('samePhone')])
      .where('clinic_id', '=', actor.clinicId)
      .where('deleted_at', 'is', null)
      .where((eb) => (personOnly ? samePerson : eb.or([eb('phone', '=', p.phone), samePerson])))
      // Одним телефоном пользуется семья: сначала показываем того же человека, а не родственника.
      .orderBy(samePerson, 'desc')
      .orderBy('samePhone', 'desc')
      .orderBy('created_at')
      .executeTakeFirst();
  }

  private async checkBirthDate(trx: Trx, actor: ClinicScope, value: string): Promise<void> {
    const d = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d\d-\d\d$/.test(value) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw invalid('Проверьте дату рождения.');
    const today = await clinicToday(trx, actor.clinicId);
    if (value > today) throw invalid('Дата рождения не может быть в будущем.');
    if (value < `${Number(today.slice(0, 4)) - 121}${today.slice(4)}`) throw invalid('Проверьте год рождения.');
  }
}

function phoneOf(raw: string): string {
  const phone = normalizePhone(raw);
  if (!phone) throw invalid('Телефон: 10 цифр после +7, например +7 900 000-12-34');
  return phone;
}
