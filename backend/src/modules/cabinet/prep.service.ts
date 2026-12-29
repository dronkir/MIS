import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiException } from '../../common/errors';
import { clinicToday } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { HealthService } from '../patients/health.service';
import { documentKind, type Passport, PatientReader, sexOf } from '../patients/patient-reader';
import type { PatientDataDto } from '../patients/patients.dto';
import { PatientsService } from '../patients/patients.service';
import { SubmissionsService } from '../patients/submissions.service';
import { VisitsReader } from '../schedule/visits.reader';
import type { PersonProfileDto, PrepDto, RemindersDto, SubmitDataDto, SubmitHealthDto } from './cabinet.dto';
import type { PatientSession } from './cabinet-auth.service';
import { isUpcoming } from './cabinet.rules';
import { CabinetService } from './cabinet.service';
import { changeErrors, CONTRACT_FIELDS, contractErrors, type ContractField, type ContractForm, HEALTH_FORM_VALID_MONTHS, hideNumber, missingFields, SECRET_FIELDS } from './prep.rules';

const isoOf = (d: string, years: number) => `${Number(d.slice(0, 4)) - years}${d.slice(4)}`;

/** Подготовка к визиту из приложения (ПРЛ). Пациент карточку не правит: присланное сверяют в клинике, анкету подтверждает врач. */
@Injectable()
export class PrepService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly cabinet: CabinetService,
    private readonly patients: PatientReader,
    private readonly cards: PatientsService,
    private readonly submissions: SubmissionsService,
    private readonly health: HealthService,
    private readonly visits: VisitsReader,
  ) {}

  async prep(s: PatientSession, id: string): Promise<PrepDto> {
    const c = await this.context(this.db as Trx, s, id);
    if (!c.next) return {};
    const { data, minor, sex, consent, health, sent, signed } = c;
    return { visit: { visitId: c.next.id, start: c.next.start.toISOString(), data, sent, signed, minor, sex, consent, health } };
  }

  async profile(s: PatientSession, id: string): Promise<PersonProfileDto> {
    const c = await this.context(this.db as Trx, s, id);
    const fields = { ...c.form };
    for (const k of SECRET_FIELDS) fields[k] = hideNumber(fields[k]);
    return {
      fullName: [c.p.last_name, c.p.first_name, c.p.middle_name].filter(Boolean).join(' '),
      birthDate: String(c.p.birth_date),
      phone: c.p.phone,
      minor: c.minor,
      fields: fields as PersonProfileDto['fields'],
      pending: CONTRACT_FIELDS.filter((k) => c.form[k] !== c.card[k]),
      consent: c.consent,
      health: { status: !c.filledAt ? 'missing' : c.health ? 'expired' : 'ok', ...(c.filledAt && { filledAt: c.filledAt.toISOString() }) },
    };
  }

  /** Правка из «Моих данных» (ПРЛ-12). Визит не нужен: пациент сам решил обновить карточку. */
  changeData(s: PatientSession, id: string, { data, consent }: SubmitDataDto): Promise<void> {
    return this.write(s, id, consent, false, async (trx, c) => {
      // Уже указанный пол меняют только в клинике.
      const given = Object.fromEntries(Object.entries(data).filter(([k, v]) => v && v !== c.form[k as ContractField] && !(k === 'sex' && c.form.sex))) as Partial<ContractForm>;
      const form = { ...c.form, ...given };
      const touched = (k: string) => k in given || (k === 'repDoc' && given.repName) || (k === 'repName' && given.repDoc);
      const errors = { ...Object.fromEntries(Object.entries(contractErrors(form, c.minor)).filter(([k]) => touched(k))), ...changeErrors(data as Partial<ContractForm>) };
      if (Object.keys(errors).length > 0) throw new ApiException('VALIDATION', 'Проверьте поля.', HttpStatus.UNPROCESSABLE_ENTITY, errors);
      const n = Object.keys(given).length;
      if (n === 0) return;
      const { repName, repDoc, ...fields } = given;
      const next = { ...c.submitted, ...fields, ...((repName || repDoc) && { representative: { fullName: form.repName, document: form.repDoc } }) };
      await this.submissions.submit(trx, id, 'app', next as PatientDataDto);
      await this.cards.log(trx, s, id, 'create', `пациент прислал свои данные, полей: ${n}`);
    });
  }

  submitHealth(s: PatientSession, id: string, { answers, consent }: SubmitHealthDto): Promise<void> {
    return this.write(s, id, consent, true, async (trx, c) => {
      const version = await this.health.submitByPatient(trx, id, 'app', answers as unknown as Record<string, unknown>, c.sex);
      await this.cards.log(trx, s, id, 'create', `анкета здоровья заполнена пациентом, версия ${version}`);
    });
  }

  async reminders(s: PatientSession, id: string): Promise<RemindersDto> {
    this.cabinet.own(s, id, 'Пациент не найден.');
    return { on: (await this.patients.row(this.db, s, id)).notify_channel !== 'none' };
  }

  setReminders(s: PatientSession, id: string, on: boolean): Promise<void> {
    this.cabinet.own(s, id, 'Пациент не найден.');
    return this.db.transaction().execute((trx) => this.cards.setRemindersByPatient(trx, s, id, on));
  }

  /** Анкету без повода не собираем: нужен предстоящий визит. Согласие нужно всегда, если его ещё не подписали. */
  private async write(s: PatientSession, id: string, given: boolean, needVisit: boolean, fn: (trx: Trx, c: Awaited<ReturnType<PrepService['context']>>) => Promise<void>): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const c = await this.context(trx, s, id, true);
      if (needVisit && !c.next) throw new ApiException('INVALID_STATUS', 'Предстоящих визитов нет, данные пока не нужны.');
      if (c.consent && !given) throw new ApiException('CONSENT_REQUIRED', 'Без согласия на обработку данных заполнить их здесь нельзя.', HttpStatus.UNPROCESSABLE_ENTITY);
      await fn(trx, c);
      if (c.consent) await this.cards.log(trx, s, id, 'create', 'пациент согласился на обработку данных, введённых в приложении');
    });
  }

  private async context(trx: Trx, s: PatientSession, id: string, lock = false) {
    this.cabinet.own(s, id, 'Пациент не найден.');
    const p = await this.patients.row(trx, s, id, lock);
    const now = Date.now();
    const visits = await this.visits.ofPatients(trx, s.clinicId, [id]);
    const next = visits.filter((a) => isUpcoming(a, now)).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
    const [signings, forms, pending, rep, today] = await Promise.all([
      this.patients.signings(id),
      this.patients.healthFormFacts(id),
      this.patients.pendingSubmission(id, trx),
      this.patients.guardian(trx, id),
      clinicToday(trx, s.clinicId),
    ]);
    const signedKinds = new Set(signings.map(documentKind));
    const signed = signedKinds.has('contract') && signedKinds.has('pd_consent');
    const minor = String(p.birth_date) > isoOf(today, 18);
    const was = pending?.data;
    const passport = (p.passport ?? {}) as Passport;
    const card: ContractForm = {
      passport: passport.number ?? '',
      passportIssued: passport.issued ?? '',
      address: p.address ?? '',
      email: p.email ?? '',
      inn: p.inn ?? '',
      sex: sexOf(p),
      repName: rep?.fullName ?? '',
      repDoc: rep?.document ?? '',
    };
    const form: ContractForm = {
      passport: was?.passport ?? card.passport,
      passportIssued: was?.passportIssued ?? card.passportIssued,
      address: was?.address ?? card.address,
      email: was?.email ?? card.email,
      inn: was?.inn ?? card.inn,
      sex: was?.sex || card.sex,
      repName: was?.representative?.fullName ?? card.repName,
      repDoc: was?.representative?.document ?? card.repDoc,
    };
    const firstVisit = !visits.some((a) => a.status === 'completed');
    const filled = forms[0] && (await clinicToday(trx, s.clinicId, forms[0].filled_at));
    return {
      p,
      next,
      form,
      card,
      filledAt: forms[0]?.filled_at,
      submitted: was,
      minor,
      sex: form.sex as 'М' | 'Ж' | '',
      signed,
      sent: Boolean(pending),
      consent: !signedKinds.has('pd_consent'),
      data: missingFields(form, minor, { firstVisit, adminDocsReady: signed }),
      health: !filled || filled <= isoOf(today, HEALTH_FORM_VALID_MONTHS / 12),
    };
  }
}
