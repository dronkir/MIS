import { useCallback } from 'react';
import { consentOf, IDS_LABEL } from '../../domain/consents';
import { ageOn, formatDate } from '../../domain/time';
import type { ConsentKind, IdsKind, Patient, Service } from '../../domain/types';
import s from './IdsPrint.module.css';
import { usePrintSheet } from './printSheet';

/** Вмешательство, которое попадает в бланк ИДС: услуга из плана, приёма или визита. */
export interface IdsIntervention {
  name: string;
  tooth?: string;
}

export interface IdsSheetData {
  kind: ConsentKind;
  patient: Patient;
  doctorName: string;
  /** Дата визита, YYYY-MM-DD: на неё считается возраст и ставится дата в бланке. */
  date: string;
  clinicAddress: string;
  interventions: IdsIntervention[];
}

/**
 * Вмешательства вида kind для бланка: услуги приёма, затем невыполненные пункты плана,
 * затем услуги, с которыми пациент записан. Повторы (та же услуга на тот же зуб) убираются.
 */
export function collectIdsInterventions(
  kind: ConsentKind,
  sources: { serviceId: string; name: string; tooth?: string; idsKind?: IdsKind; consultation?: boolean }[],
  services: Pick<Service, 'id' | 'idsKind' | 'consultation'>[],
): IdsIntervention[] {
  const out: IdsIntervention[] = [];
  for (const x of sources) {
    const known = x.idsKind ? { idsKind: x.idsKind, consultation: x.consultation } : services.find((v) => v.id === x.serviceId);
    if (!known || consentOf(known) !== kind) continue;
    // Услуга из записи (без зуба) не дублирует ту же услугу, уже указанную с зубом.
    if (out.some((o) => o.name === x.name && (o.tooth === x.tooth || !x.tooth))) continue;
    out.push({ name: x.name, tooth: x.tooth });
  }
  return out;
}

/**
 * Кто подписывает ИДС (ст. 20, ст. 54 323-ФЗ): до 15 лет — законный представитель,
 * с 15 лет — сам пациент.
 */
export function idsSigner(patient: Patient, date: string): 'patient' | 'representative' {
  return ageOn(patient.birthDate, date) < 15 ? 'representative' : 'patient';
}

/**
 * Бланк ИДС для печати из приёма. Пока юрист не передал утверждённые шаблоны (ДОК-01),
 * это черновая форма: данные пациента, врача и перечень вмешательств подставлены,
 * юридический текст помечен местом под шаблон. На бэкенде бланк будет собираться
 * через POST /documents/render из шаблона ids_<вид> (document_template).
 */
export function IdsSheet({ data }: { data: IdsSheetData }) {
  const { patient, kind } = data;
  const fio = `${patient.lastName} ${patient.firstName} ${patient.middleName}`.trim();
  const signer = idsSigner(patient, data.date);
  return (
    <article className={s.sheet} aria-label={`Бланк ИДС: ${IDS_LABEL[kind]}`}>
      <p className={s.draft}>Черновая форма. Текст будет заменён утверждённым шаблоном юриста.</p>
      <h1 className={s.title}>
        Информированное добровольное согласие на медицинское вмешательство
        <br />
        <span>Вид вмешательства: {IDS_LABEL[kind]}</span>
      </h1>
      <p>Медицинская организация: [НАИМЕНОВАНИЕ КЛИНИКИ], {data.clinicAddress}</p>
      <dl className={s.fields}>
        <dt>Пациент</dt>
        <dd>{fio}</dd>
        <dt>Дата рождения</dt>
        <dd>{formatDate(patient.birthDate)}</dd>
        <dt>Медицинская карта</dt>
        <dd>№ {patient.cardNo}</dd>
        {signer === 'representative' && (
          <>
            <dt>Законный представитель</dt>
            <dd>{patient.representative ? `${patient.representative.fullName}, ${patient.representative.document}` : '______________________________________________'}</dd>
          </>
        )}
        <dt>Лечащий врач</dt>
        <dd>{data.doctorName}</dd>
      </dl>

      <h2 className={s.h2}>Планируемые вмешательства</h2>
      {data.interventions.length > 0 ? (
        <ol className={s.list}>
          {data.interventions.map((i, idx) => (
            <li key={idx}>
              {i.name}
              {i.tooth ? `, зуб ${i.tooth}` : ''}
            </li>
          ))}
        </ol>
      ) : (
        <p>Вмешательства вида «{IDS_LABEL[kind]}» по назначению лечащего врача.</p>
      )}

      <h2 className={s.h2}>Разъяснено пациенту</h2>
      <p className={s.placeholder}>
        [ТЕКСТ ШАБЛОНА: цель и методы вмешательства, возможные варианты, связанный с ними риск и последствия,
        предполагаемые результаты, право отказаться от вмешательства или потребовать его прекращения.]
      </p>
      <p>
        Мне в доступной форме разъяснены цели, методы, риски и последствия перечисленных вмешательств, а также
        альтернативные варианты лечения. На мои вопросы даны ответы. Я даю согласие на эти вмешательства.
      </p>

      <div className={s.signs}>
        <div>
          <span className={s.line} />
          {signer === 'representative' ? 'Подпись законного представителя' : 'Подпись пациента'}
        </div>
        <div>
          <span className={s.line} />
          Расшифровка
        </div>
        <div>
          <span className={s.line} />
          Подпись врача, {data.doctorName}
        </div>
        <div>
          <span className={s.line} />
          Дата: {formatDate(data.date)}
        </div>
      </div>
    </article>
  );
}

/** Печать одного бланка ИДС без остальной страницы. */
export function useIdsPrint() {
  const { print, portal } = usePrintSheet('ids');
  return { print: useCallback((data: IdsSheetData) => print(<IdsSheet data={data} />), [print]), portal };
}
