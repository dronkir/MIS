import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { RosterView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { hoursText, rosterTotals, rosterWarnings } from '../../domain/roster';
import { formatMonth } from '../../domain/time';
import { Button, Callout, Modal, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';

export function ApproveModal({ view, onClose }: { view: RosterView; onClose: () => void }) {
  const toast = useToast();
  const { today } = useSession();
  const { month, version } = view.period;
  const approve = useOperationalMutation(() => api.approveRoster(month, version));
  const warnings = rosterWarnings(view.rows, month, today);
  const hours = view.rows.reduce((n, r) => n + rosterTotals(r, today).factMin, 0);

  return (
    <Modal open title={`Утвердить график: ${formatMonth(`${month}-01`)}`} onClose={onClose}>
      <p>Всего в графике {hoursText(hours)} ч. График станет табелем, и на этот месяц откроется запись пациентов.</p>
      <p>Вернуть его в черновик нельзя: дальше каждое изменение вносится с причиной.</p>
      {warnings.length > 0 && (
        <Callout tone="warn" title="Проверьте перед утверждением">
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
      <div className={shared.formActions}>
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
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
