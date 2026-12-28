import { useSession } from '../../app/session';
import { api, DATA_SOURCE } from '../../data/api';
import { useOnline } from '../../data/connection';
import type { AppointmentView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { canInvite } from '../../domain/appointment';
import { hhmm } from '../../domain/time';
import { Button, Callout, useToast } from '../../ui';

/** Приглашение пациента через табло в холле. На сервере приглашений пока нет, поэтому там кнопка не показывается. */
export function InviteToRoom({ visit, roomName }: { visit: AppointmentView; roomName: string }) {
  const { can, today, user } = useSession();
  const online = useOnline();
  const toast = useToast();
  const invite = useOperationalMutation(() => api.invite(visit.id, visit.version));
  const cancel = useOperationalMutation(() => api.cancelInvite(visit.id, visit.version));
  if (DATA_SOURCE === 'api' || !canInvite(visit, today, can, user.doctorId)) return null;

  const disabled = invite.isPending || cancel.isPending || !online;
  const onTheBoard = `${hhmm(visit.start)} · ${roomName}`;
  const send = () => invite.mutate(undefined, { onSuccess: () => toast.notify(`На табло: ${onTheBoard}.`), onError: toast.fail });

  if (!visit.called) {
    return (
      <Button size="lg" block disabled={disabled} onClick={send}>
        Пригласить в {roomName.toLowerCase()}
      </Button>
    );
  }
  return (
    <Callout tone="info" title="Пациент приглашён">
      <span>На табло в холле: {onTheBoard}. Приглашение исчезнет, когда врач начнёт приём.</span>
      <Button disabled={disabled} onClick={send}>
        Пригласить ещё раз
      </Button>
      <Button variant="ghost" disabled={disabled} onClick={() => cancel.mutate(undefined, { onSuccess: () => toast.notify('Приглашение снято с табло.'), onError: toast.fail })}>
        Снять с табло
      </Button>
    </Callout>
  );
}
