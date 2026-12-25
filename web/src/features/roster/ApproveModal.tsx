import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { RosterView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { hoursText, rosterTotals, rosterWarnings } from '../../domain/roster';
import { formatMonth } from '../../domain/time';
import { Button, Callout, Modal, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';

/** Проверка месяца. Утвердить может только управляющая, ассистент видит те же замечания заранее. */
export function ApproveModal({ view, onClose }: { view: RosterView; onClose: () => void }) {
  const toast = useToast();
  const { today, can } = useSession();
  const canManage = can('roster.manage');
  const { month, version } = view.period;
  const approve = useOperationalMutation(() => api.approveRoster(month, version));
  const warnings = rosterWarnings(view.rows, month, today);
  const hours = view.rows.reduce((n, r) => n + rosterTotals(r, today).factMin, 0);

  return (
    <Modal open title={`${canManage ? 'Утвердить' : 'Проверить'} график: ${formatMonth(`${month}-01`)}`} onClose={onClose}>
      <p>Всего в графике {hoursText(hours)} ч.{canManage && ' График станет табелем, и на этот месяц откроется запись пациентов.'}</p>
      <p>{canManage ? 'Вернуть его в черновик нельзя: дальше каждое изменение вносится с причиной.' : 'Когда график готов, попросите управляющую его утвердить.'}</p>
      {warnings.length === 0 ? (
        <Callout tone="ok">Замечаний нет.</Callout>
      ) : (
        <Callout tone="warn" title="Проверьте перед утверждением">
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
      <div className={shared.formActions}>
        {canManage && (
          <Button
            variant="primary"
            disabled={approve.isPending}
            onClick={() =>
              approve.mutate(undefined, {
                onSuccess: () => {
                  toast.notify('График утверждён. Теперь это табель.');
                  onClose();
                },
                onError: toast.fail,
              })
            }
          >
            Утвердить
          </Button>
        )}
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
