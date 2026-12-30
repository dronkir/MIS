import { Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { notFound } from '../../common/errors';
import { clinicToday, fullNameOf, shortNameOf } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { Patient } from '../../db/schema';
import { type Actor, byPatient, can, type ClinicScope } from '../auth/actor';
import { alertsFrom, type HealthAnswers, type Sex } from './health-questions';
import type { DocumentKind, IdsKind, MarkerCode, PatientDocumentDto, PatientDto, SignedKind, SubmissionDto } from './patients.dto';

export type PatientRow = Selectable<Patient>;
export interface Passport {
  number?: string;
  issued?: string;
}

/** Всё, что нужно сетке, спискам и записи о пациенте. Уже урезано по правам сотрудника. */
export interface PatientBrief {
  id: string;
  fullName: string;
  shortName: string;
  phone: string;
  birthDate: string;
  cardNo: string;
  debtKop: number;
  advanceKop: number;
  hasMedicalAlert: boolean;
  /** Системные и ручные, по важности. */
  markers: MarkerCode[];
  activeComplaint?: { text: string };
  /** Договор и согласие на ПДн подписаны. */
  adminDocsReady: boolean;
  signedIds: IdsKind[];
  /** Все подписанные документы: для проверки перед приёмом. */
  signed: SignedKind[];
}

export const cardNoOf = (p: { card_no: number }) => String(p.card_no).padStart(6, '0');
export const sexOf = (p: { sex: string | null }): Sex => (p.sex === 'M' ? 'М' : p.sex === 'F' ? 'Ж' : '');
export const documentKind = (d: { kind: string; ids_kind: string | null }) => (d.kind === 'ids' ? `ids_${d.ids_kind}` : d.kind) as SignedKind;

/** ПАЦ: чтение карточек. Другие блоки берут данные пациентов отсюда, а не из таблиц. */
@Injectable()
export class PatientReader {
  constructor(@InjectDb() private readonly db: Db) {}

  /** Карточка своей клиники. С lock изменения одного пациента идут по очереди. */
  async row(db: Db | Trx, actor: ClinicScope, id: string, lock = false): Promise<PatientRow> {
    const p = await db
      .selectFrom('patient')
      .selectAll()
      .where('id', '=', id)
      .where('clinic_id', '=', actor.clinicId)
      .where('deleted_at', 'is', null)
      .$if(lock, (q) => q.forUpdate())
      .executeTakeFirst();
    if (!p) throw notFound('Пациент не найден.');
    return p as PatientRow;
  }

  /** ПАЦ-02: части ФИО в любом порядке, е = ё, телефон с 8 или +7. Пациенты с активной жалобой сверху. */
  async searchIds(actor: Actor, q: string, limit: number): Promise<string[]> {
    const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
    const needle = q.trim().toLowerCase().replaceAll('ё', 'е');
    const digits = needle.replace(/\D/g, '');
    const isPhone = digits.length >= 2 && !/\p{L}/u.test(needle);
    // Без права на контакты поиск по цифрам выдал бы номер подбором.
    if (isPhone && !can(actor, 'patient.contacts.view')) return [];
    const words = isPhone ? [] : needle.split(/\s+/).filter(Boolean);
    const rows = await this.db
      .selectFrom('patient as p')
      .select('p.id')
      .where('p.clinic_id', '=', actor.clinicId)
      .where('p.deleted_at', 'is', null)
      .where((eb) => eb.and(words.map((w) => eb('p.search_text', 'like', like(w)))))
      .$if(isPhone, (qb) => qb.where((eb) => eb.or([eb('p.phone', 'like', like(digits)), ...(digits.startsWith('8') ? [eb('p.phone', 'like', `+7${digits.slice(1)}%`)] : [])])))
      .orderBy((eb) => eb.exists(eb.selectFrom('patient_complaint as c').select('c.id').whereRef('c.patient_id', '=', 'p.id').where('c.resolved_at', 'is', null)), 'desc')
      .orderBy('p.last_name')
      .orderBy('p.first_name')
      .orderBy('p.id')
      .limit(limit)
      .execute();
    return rows.map((r) => r.id);
  }

  /** ЛК-01: чьи это телефон и дата рождения. */
  async idsByPhone(db: Db | Trx, { clinicId }: ClinicScope, phone: string, birthDate: string): Promise<string[]> {
    const rows = await db.selectFrom('patient').select('id').where('clinic_id', '=', clinicId).where('phone', '=', phone).where('birth_date', '=', birthDate).where('deleted_at', 'is', null).execute();
    return rows.map((r) => r.id);
  }

  async briefs(actor: Actor, ids: string[], db: Db | Trx = this.db): Promise<Map<string, PatientBrief>> {
    if (ids.length === 0) return new Map();
    const childAfter = await this.adultBirthDate(db, actor);
    const rows = await db
      .selectFrom('patient as p')
      .innerJoin('patient_money as b', 'b.patient_id', 'p.id')
      .select(['p.id', 'p.last_name', 'p.first_name', 'p.middle_name', 'p.phone', 'p.birth_date', 'p.card_no'])
      .select([sql<number>`b.debt_kop`.as('debt'), sql<number>`b.advance_kop`.as('advance')])
      .select((eb) => [
        eb.selectFrom('patient_complaint as c').select('c.text').whereRef('c.patient_id', '=', 'p.id').where('c.resolved_at', 'is', null).orderBy('c.created_at', 'desc').limit(1).as('complaint'),
        eb
          .or([
            eb.exists(eb.selectFrom('patient_alert as a').select('a.id').whereRef('a.patient_id', '=', 'p.id').where('a.deleted_at', 'is', null)),
            eb.exists(eb.selectFrom('health_form_current as h').select('h.id').whereRef('h.patient_id', '=', 'p.id').where(sql<boolean>`h.answers @? '$.* ? (@.value != "no")'`)),
          ])
          .as('alert'),
        sql<string[]>`array(${eb
          .selectFrom('patient_document as d')
          .select(sql<string>`coalesce('ids_' || d.ids_kind, d.kind)`.as('k'))
          .distinct()
          .whereRef('d.patient_id', '=', 'p.id')
          .where('d.signed_at', 'is not', null)
          .where('d.deleted_at', 'is', null)})`.as('signed'),
        sql<MarkerCode[]>`array(${eb.selectFrom('patient_marker as m').innerJoin('marker_type as t', 't.code', 'm.code').select('m.code').whereRef('m.patient_id', '=', 'p.id').orderBy('t.sort_order')})`.as('manual'),
      ])
      .where('p.clinic_id', '=', actor.clinicId)
      .where('p.id', 'in', ids)
      .execute();

    return new Map(
      rows.map((p) => {
        // Даже сам факт медпредупреждения — сведение о здоровье: без полной карточки не отдаём (КЦ-05).
        const hasMedicalAlert = Boolean(p.alert) && can(actor, 'patient.card.view');
        const system: [MarkerCode, boolean][] = [
          ['complaint', p.complaint !== null],
          ['medical', hasMedicalAlert],
          // Первичный = договор ещё не подписан: ему нужно «Оформление прихода».
          ['first', !p.signed.includes('contract')],
          ['debt', p.debt > 0],
          ['child', p.birth_date > childAfter],
        ];
        return [
          p.id,
          {
            id: p.id,
            fullName: fullNameOf(p),
            shortName: shortNameOf(p),
            phone: can(actor, 'patient.contacts.view') ? p.phone : '',
            birthDate: p.birth_date,
            cardNo: cardNoOf(p),
            debtKop: p.debt,
            advanceKop: p.advance,
            hasMedicalAlert,
            markers: [...system.filter(([, on]) => on).map(([code]) => code), ...p.manual],
            activeComplaint: p.complaint === null ? undefined : { text: p.complaint },
            adminDocsReady: p.signed.includes('contract') && p.signed.includes('pd_consent'),
            signedIds: p.signed.filter((k) => k.startsWith('ids_')).map((k) => k.slice(4) as IdsKind),
            signed: p.signed as SignedKind[],
          },
        ];
      }),
    );
  }

  /** Карточка в объёме прав: анкета — врачу и ассистенту; паспорт, документы и закрытые жалобы — всем, кроме оператора КЦ. */
  async card(actor: Actor, p: PatientRow, brief: PatientBrief): Promise<PatientDto> {
    const full = can(actor, 'patient.card.view');
    const medical = can(actor, 'patient.medical.view');
    const contacts = can(actor, 'patient.contacts.view');
    const [source, guardian, manual, complaints, documents, health] = await Promise.all([
      p.source_id ? this.db.selectFrom('lead_source').select('name').where('id', '=', p.source_id).executeTakeFirst() : undefined,
      this.db.selectFrom('patient_guardian').select(['full_name', 'document']).where('patient_id', '=', p.id).where('deleted_at', 'is', null).executeTakeFirst(),
      this.db.selectFrom('patient_marker').select('code').where('patient_id', '=', p.id).execute(),
      this.complaints(p.id, !full),
      full ? this.documents(p.id) : [],
      medical ? this.health(p.id) : undefined,
    ]);
    const passport = (p.passport ?? {}) as Passport;
    const manualCodes = new Set(manual.map((m) => m.code));
    return {
      id: p.id,
      lastName: p.last_name,
      firstName: p.first_name,
      middleName: p.middle_name ?? '',
      birthDate: p.birth_date as unknown as string,
      sex: sexOf(p),
      phone: contacts ? p.phone : '',
      cardNo: brief.cardNo,
      source: source?.name ?? '',
      createdAt: (p.created_at as Date).toISOString(),
      email: (contacts && p.email) || undefined,
      reminderChannel: p.notify_channel === 'none' ? null : (p.notify_channel as 'sms' | 'max'),
      markers: brief.markers.filter((m) => manualCodes.has(m)),
      complaints,
      advanceKop: brief.advanceKop,
      documents,
      medicalAlerts: health?.alerts ?? [],
      doctorAlerts: health?.doctorAlerts ?? [],
      healthForm: health?.form,
      representative: guardian && { fullName: guardian.full_name, document: full ? guardian.document : '' },
      ...(full && { passport: passport.number, passportIssued: passport.issued, address: p.address ?? undefined, inn: p.inn ?? undefined }),
    };
  }

  /** То, что пациент заполнил сам и никто ещё не проверил. */
  async pendingSubmission(patientId: string, db: Db | Trx = this.db): Promise<SubmissionDto | undefined> {
    const s = await db.selectFrom('patient_submission').select(['id', 'channel', 'created_at', 'payload']).where('patient_id', '=', patientId).where('status', '=', 'new').executeTakeFirst();
    return s && { id: s.id, channel: s.channel as SubmissionDto['channel'], createdAt: s.created_at.toISOString(), data: s.payload as unknown as SubmissionDto['data'] };
  }

  private async complaints(patientId: string, onlyActive: boolean): Promise<PatientDto['complaints']> {
    const rows = await this.db
      .selectFrom('patient_complaint as c')
      .leftJoin('app_user as u', 'u.id', 'c.created_by')
      .leftJoin('employee as e', 'e.id', 'u.employee_id')
      .selectAll('c')
      .select(['e.last_name', 'e.first_name', 'e.middle_name'])
      .where('c.patient_id', '=', patientId)
      .$if(onlyActive, (q) => q.where('c.resolved_at', 'is', null))
      .orderBy('c.created_at', 'desc')
      .execute();
    return rows.map((c) => ({
      id: c.id,
      text: c.text,
      status: c.resolved_at ? 'resolved' : 'active',
      createdAt: c.created_at.toISOString(),
      createdBy: whoOf(c) ?? byPatient(c.channel) ?? 'пациент',
      appointmentId: c.appointment_id ?? undefined,
      resolvedAt: c.resolved_at?.toISOString(),
      resolveReason: c.resolve_reason ?? undefined,
    }));
  }

  async guardian(db: Db | Trx, patientId: string): Promise<{ fullName: string; document: string } | undefined> {
    const g = await db.selectFrom('patient_guardian').select(['full_name', 'document']).where('patient_id', '=', patientId).where('deleted_at', 'is', null).executeTakeFirst();
    return g && { fullName: g.full_name, document: g.document };
  }

  /** Все подписания, свежие сверху. */
  signings(patientId: string) {
    return this.db
      .selectFrom('patient_document as d')
      .leftJoin('app_user as u', 'u.id', 'd.created_by')
      .leftJoin('employee as e', 'e.id', 'u.employee_id')
      .select(['d.id', 'd.kind', 'd.ids_kind', 'd.signed_at', 'd.scan_marked_at', 'd.file_id', 'd.signature_kind', 'e.last_name', 'e.first_name', 'e.middle_name'])
      .where('d.patient_id', '=', patientId)
      .where('d.kind', 'in', ['contract', 'pd_consent', 'reminders_consent', 'ids'])
      .where('d.signed_at', 'is not', null)
      .where('d.deleted_at', 'is', null)
      .orderBy('d.signed_at', 'desc')
      .execute();
  }

  /** Заполнения анкеты без ответов: дату видит и администратор. */
  healthFormFacts(patientId: string) {
    return this.db
      .selectFrom('health_form as h')
      .leftJoin('app_user as u', 'u.id', 'h.filled_by')
      .leftJoin('employee as e', 'e.id', 'u.employee_id')
      .select(['h.id', 'h.filled_at', 'e.last_name', 'e.first_name', 'e.middle_name'])
      .where('h.patient_id', '=', patientId)
      .orderBy('h.version', 'desc')
      .execute();
  }

  /** По одной строке на вид документа: действует последнее подписание. */
  private async documents(patientId: string): Promise<PatientDocumentDto[]> {
    const [signings, forms] = await Promise.all([this.signings(patientId), this.healthFormFacts(patientId)]);
    const latest = new Map<DocumentKind, PatientDocumentDto>();
    for (const d of signings) {
      const kind = documentKind(d);
      if (!latest.has(kind)) latest.set(kind, { kind, signedAt: d.signed_at!.toISOString(), signedBy: whoOf(d) ?? byPatient(d.signature_kind), scanAttached: Boolean(d.scan_marked_at ?? d.file_id) });
    }
    if (forms[0]) latest.set('health_form', { kind: 'health_form', signedAt: forms[0].filled_at.toISOString(), signedBy: whoOf(forms[0]) ?? 'пациент онлайн', scanAttached: false });
    return [...latest.values()];
  }

  /** Для экрана приёма. Право patient.medical.view проверяет вызывающий. */
  async medicalAlerts(patientId: string): Promise<string[]> {
    return (await this.health(patientId)).alerts;
  }

  private async health(patientId: string) {
    const [forms, manual] = await Promise.all([
      this.db
        .selectFrom('health_form as h')
        .innerJoin('health_form_current as cur', 'cur.id', 'h.id')
        .leftJoin('app_user as fu', 'fu.id', 'h.filled_by')
        .leftJoin('employee as f', 'f.id', 'fu.employee_id')
        .leftJoin('app_user as cu', 'cu.id', 'h.confirmed_by')
        .leftJoin('employee as c', 'c.id', 'cu.employee_id')
        .select(['h.version', 'h.answers', 'h.channel', 'h.filled_at', 'h.confirmed_at'])
        .select(['f.last_name', 'f.first_name', 'f.middle_name', 'c.last_name as c_last', 'c.first_name as c_first', 'c.middle_name as c_middle'])
        .where('h.patient_id', '=', patientId)
        .orderBy('h.version', 'desc')
        .execute(),
      this.db
        .selectFrom('patient_alert as a')
        .innerJoin('app_user as u', 'u.id', 'a.created_by')
        .innerJoin('employee as e', 'e.id', 'u.employee_id')
        .leftJoin('medical_alert_type as t', 't.id', 'a.alert_type_id')
        .select(['a.id', 'a.note', 't.name as type', 'a.created_at', 'e.last_name', 'e.first_name', 'e.middle_name'])
        .where('a.patient_id', '=', patientId)
        .where('a.deleted_at', 'is', null)
        .orderBy('a.created_at')
        .execute(),
    ]);
    const last = forms[0];
    const doctorAlerts = manual.map((a) => ({
      id: a.id,
      text: [a.type, a.note].filter(Boolean).join(': '),
      createdAt: a.created_at.toISOString(),
      createdBy: shortNameOf(a),
    }));
    return {
      doctorAlerts,
      alerts: [...new Set([...forms.flatMap((f) => alertsFrom(f.answers as unknown as HealthAnswers)), ...doctorAlerts.map((a) => a.text)])],
      form: last && {
        version: last.version,
        answers: last.answers as unknown as HealthAnswers,
        filledAt: last.filled_at.toISOString(),
        source: last.channel === 'doctor' ? ('doctor' as const) : ('patient_online' as const),
        filledBy: whoOf(last) ?? 'пациент',
        confirmedAt: last.confirmed_at?.toISOString(),
        confirmedBy: whoOf({ last_name: last.c_last, first_name: last.c_first, middle_name: last.c_middle }),
      },
    };
  }

  /** Родившиеся позже этой даты — младше 18 лет. */
  private async adultBirthDate(db: Db | Trx, actor: Actor): Promise<string> {
    const today = await clinicToday(db as Trx, actor.clinicId);
    return `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
  }
}

export const whoOf = (e: { last_name: string | null; first_name: string | null; middle_name: string | null }) =>
  e.last_name && e.first_name ? shortNameOf({ last_name: e.last_name, first_name: e.first_name, middle_name: e.middle_name }) : undefined;
