import type { DocumentKind, IdsKind, Patient, PatientDocument, Service } from './types';

export const IDS_LABEL: Record<IdsKind, string> = {
  therapy: 'осмотр, консультация, терапия',
  endo: 'эндодонтия',
  ortho: 'ортопедия',
  surgery: 'хирургия',
  hygiene: 'профгигиена',
};

export const DOC_LABEL: Record<Exclude<DocumentKind, `ids_${IdsKind}`>, string> = {
  contract: 'Договор на платные медицинские услуги',
  pd_consent: 'Согласие на обработку персональных данных',
  reminders_consent: 'Согласие на напоминания (SMS, MAX)',
  health_form: 'Анкета здоровья',
};

export function docLabel(kind: DocumentKind): string {
  if (kind.startsWith('ids_')) return `ИДС: ${IDS_LABEL[kind.slice(4) as IdsKind]}`;
  return DOC_LABEL[kind as keyof typeof DOC_LABEL];
}

export function findDoc(patient: Patient, kind: DocumentKind): PatientDocument | undefined {
  return patient.documents.find((d) => d.kind === kind);
}

export function isSigned(patient: Patient, kind: DocumentKind): boolean {
  return Boolean(findDoc(patient, kind)?.signedAt);
}

export function idsKindsFor(services: Pick<Service, 'idsKind'>[]): IdsKind[] {
  const kinds = new Set<IdsKind>(services.map((s) => s.idsKind));
  if (kinds.size === 0) kinds.add('therapy');
  return [...kinds];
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
export function startGate(patient: Patient, visitServices: Pick<Service, 'idsKind'>[]): GateCheck[] {
  const checks: GateCheck[] = [
    { key: 'contract', label: 'Договор', ok: isSigned(patient, 'contract'), owner: 'arrival' },
    { key: 'pd_consent', label: 'Согласие на ПДн', ok: isSigned(patient, 'pd_consent'), owner: 'arrival' },
  ];
  for (const kind of idsKindsFor(visitServices)) {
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
