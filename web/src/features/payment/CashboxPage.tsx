import { useClinicStatus } from '../../data/queries';
import { hhmm } from '../../domain/time';
import { Callout, Card, PageHeader } from '../../ui';
import { ToPayQueue } from '../shared/ToPayQueue';

export function CashboxPage() {
  const status = useClinicStatus();
  const shift = status.data?.cashShift;
  return (
    <>
      <PageHeader title="Касса" meta={shift?.open ? <span>Смена № {shift.number} открыта в {hhmm(shift.openedAt)}</span> : <span>Смена закрыта</span>} />
      <ToPayQueue />
      <Card>
        <Callout tone="info" title="Открытие и закрытие смены, X- и Z-отчёты, возвраты">
          Следующий раунд дизайна (КСС-05). Закрыть смену нельзя, пока в очереди «К оплате» есть пациенты.
        </Callout>
      </Card>
    </>
  );
}
