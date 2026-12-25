import { Fragment } from 'react';
import { useParams } from 'react-router';
import { fatal } from '../../data/connection';
import { useSignedEstimate } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { formatDate, hhmm } from '../../domain/time';
import { Button, Callout, ErrorState, Loading, numClass, PageHeader, Table } from '../../ui';
import { IncludesList } from '../shared/ServiceIncludes';
import s from './plan.module.css';

/** ПЛН-03: смета в том виде, в каком её подписал пациент. Только просмотр и печать. */
export function SignedEstimatePage() {
  const { planId = '', revision = '' } = useParams();
  const estimate = useSignedEstimate(planId, Number(revision));
  if (estimate.isLoading) return <Loading what="Открываю смету" />;
  if (fatal(estimate.error) || !estimate.data) return <ErrorState error={estimate.error} />;
  const e = estimate.data;

  return (
    <>
      <PageHeader
        back={{ to: `/plans/${planId}`, label: `План № ${e.planNumber}` }}
        title={`${e.revision === 1 ? 'Подписанная смета' : `Подписанное изменение, версия ${e.revision}`} · план № ${e.planNumber}`}
        meta={
          <span className={s.muted}>
            {e.title} · пациент: {e.patientName} · врач: {e.doctorName}
          </span>
        }
        actions={
          <Button className="no-print" onClick={() => window.print()}>
            Печать
          </Button>
        }
      />
      <Callout tone="info">
        Подписана {formatDate(e.signedAt)} в {hhmm(e.signedAt)}. Подпись пациента отметил врач: {e.recordedBy} Смета показана ровно такой, какой была при подписи, и не меняется.
      </Callout>
      <Table caption={`Смета к плану № ${e.planNumber}: услуги по этапам`}>
        <thead>
          <tr>
            <th>Зуб</th>
            <th>Код</th>
            <th>Услуга</th>
            <th>Что входит в услугу</th>
            <th className={numClass}>Цена</th>
          </tr>
        </thead>
        <tbody>
          {e.stages.map((stage) => (
            <Fragment key={stage.title}>
              <tr className={s.stage}>
                <th colSpan={5} scope="rowgroup">
                  {stage.title}
                </th>
              </tr>
              {stage.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.tooth}</td>
                  <td>{i.code}</td>
                  <td>{i.name}</td>
                  <td>
                    <IncludesList items={i.includes} />
                  </td>
                  <td className={numClass}>{formatKop(i.priceKop)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th colSpan={4} scope="row">
              Итого
            </th>
            <td className={numClass}>
              <b>{formatKop(e.totalKop)}</b>
            </td>
          </tr>
        </tfoot>
      </Table>
    </>
  );
}
