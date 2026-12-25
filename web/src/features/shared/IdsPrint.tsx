import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { IDS_LABEL } from '../../domain/consents';
import { ageOn, formatDate } from '../../domain/time';
import type { IdsKind, Patient, Service } from '../../domain/types';
import s from './IdsPrint.module.css';

/** Вмешательство, которое попадает в бланк ИДС: услуга из плана, приёма или визита. */
export interface IdsIntervention {
  name: string;
  tooth?: string;
}

export interface IdsSheetData {
  kind: IdsKind;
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
  kind: IdsKind,
  sources: { serviceId: string; name: string; tooth?: string; idsKind?: IdsKind }[],
  services: Pick<Service, 'id' | 'idsKind'>[],
): IdsIntervention[] {
  const out: IdsIntervention[] = [];
  for (const x of sources) {
    if ((x.idsKind ?? services.find((v) => v.id === x.serviceId)?.idsKind) !== kind) continue;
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
      <p className={s.draft}>Черновая форма. Текст будет заменён утверждённым шаблоном юриста (ДОК-01).</p>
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

/**
 * Печать одного бланка ИДС без остальной страницы: бланк рендерится в портал
 * в body, на время печати body получает data-print="ids", и CSS прячет всё, кроме бланка.
 */
export function useIdsPrint() {
  const [sheet, setSheet] = useState<IdsSheetData | null>(null);

  useEffect(() => {
    if (!sheet) return;
    document.body.dataset.print = 'ids';
    const done = () => {
      delete document.body.dataset.print;
      setSheet(null);
    };
    window.addEventListener('afterprint', done, { once: true });
    // Даём React дорисовать портал, затем открываем диалог печати.
    const t = window.setTimeout(() => {
      window.print();
    }, 0);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('afterprint', done);
      delete document.body.dataset.print;
    };
  }, [sheet]);

  const print = useCallback((data: IdsSheetData) => setSheet(data), []);
  const portal = sheet ? createPortal(<div className={s.printRoot}><IdsSheet data={sheet} /></div>, document.body) : null;
  return { print, portal };
}
