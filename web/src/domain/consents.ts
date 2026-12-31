import type { ConsentKind, DocumentKind, IdsKind, Patient, PatientDocument, Service } from './types';

export const IDS_LABEL: Record<ConsentKind, string> = {
  exam: 'первичный осмотр и консультация',
  therapy: 'терапия',
  endo: 'эндодонтия',
  ortho: 'ортопедия',
  surgery: 'хирургия',
  hygiene: 'профгигиена',
};

export const DOC_LABEL: Record<Exclude<DocumentKind, `ids_${ConsentKind}`>, string> = {
  contract: 'Договор на платные медицинские услуги',
  pd_consent: 'Согласие на обработку персональных данных',
  reminders_consent: 'Согласие на напоминания (SMS, MAX)',
  health_form: 'Анкета здоровья',
};

export function docLabel(kind: DocumentKind): string {
  if (kind.startsWith('ids_')) return `ИДС: ${IDS_LABEL[kind.slice(4) as ConsentKind]}`;
  return DOC_LABEL[kind as keyof typeof DOC_LABEL];
}

export function findDoc(patient: Pick<Patient, 'documents'>, kind: DocumentKind): PatientDocument | undefined {
  return patient.documents.find((d) => d.kind === kind);
}

/** Документ, которым закрыто требование. Прежний бланк терапии включал осмотр и консультацию, поэтому закрывает и их. */
export function coveringDoc(patient: Pick<Patient, 'documents'>, kind: DocumentKind): PatientDocument | undefined {
  const own = findDoc(patient, kind);
  if (own?.signedAt || kind !== 'ids_exam') return own;
  const therapy = findDoc(patient, 'ids_therapy');
  return therapy?.signedAt ? therapy : own;
}

export function isSigned(patient: Pick<Patient, 'documents'>, kind: DocumentKind): boolean {
  return Boolean(coveringDoc(patient, kind)?.signedAt);
}

type IdsSubject = { idsKind: IdsKind; consultation?: boolean };

/** Какое ИДС нужно на услугу: консультация — это осмотр, а не лечение. */
export const consentOf = (x: IdsSubject): ConsentKind => (x.consultation ? 'exam' : x.idsKind);

export const ALL_CONSENTS = Object.keys(IDS_LABEL) as ConsentKind[];

/** ИДС на визит. На первом визите осмотр есть всегда, даже если записали сразу на лечение. */
export function idsKindsFor(services: IdsSubject[], firstVisit = false): ConsentKind[] {
  const kinds = new Set<ConsentKind>(services.map(consentOf));
  if (firstVisit || kinds.size === 0) kinds.add('exam');
  return ALL_CONSENTS.filter((k) => kinds.has(k));
}

export interface GateCheck {
  key: string;
  label: string;
  ok: boolean;
  /** Кто закрывает пробел: врач или ассистент при оформлении прихода либо только врач после разъяснения. */
  owner: 'arrival' | 'doctor';
}

/**
 * К-3 ревью дизайна: «Начать приём» недоступно без договора, согласия на ПДн
 * и ИДС на вид вмешательства визита. ИДС подписывается у врача после разъяснения
 * (условие 1 повторного ревью), поэтому его закрывает только врач.
 */
export function startGate(patient: Patient, visitServices: Pick<Service, 'idsKind' | 'consultation'>[], firstVisit = false): GateCheck[] {
  const checks: GateCheck[] = [
    { key: 'contract', label: 'Договор', ok: isSigned(patient, 'contract'), owner: 'arrival' },
    { key: 'pd_consent', label: 'Согласие на ПДн', ok: isSigned(patient, 'pd_consent'), owner: 'arrival' },
  ];
  for (const kind of idsKindsFor(visitServices, firstVisit)) {
    checks.push({
      key: `ids_${kind}`,
      label: `ИДС: ${IDS_LABEL[kind]}`,
      ok: isSigned(patient, `ids_${kind}`),
      owner: 'doctor',
    });
  }
  return checks;
}

export function adminDocsReady(patient: Patient): boolean {
  return isSigned(patient, 'contract') && isSigned(patient, 'pd_consent');
}
