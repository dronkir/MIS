import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { CabinetInfo, CabinetSlot, CabinetVisit } from '../../domain/cabinet';
import { Button, Loading } from '../../ui';
import { BackButton, doctorOf, Problem, SlotPicker, whenText } from './shared';
import { useCabinet } from './client';
import s from './cabinet.module.css';

export function MoveVisit({ info, visit, onBack, onDone }: { info: CabinetInfo; visit: CabinetVisit; onBack: () => void; onDone: (text: string) => Promise<void> }) {
  const { api, scope } = useCabinet();
  const [slot, setSlot] = useState<CabinetSlot | null>(null);
  const slots = useQuery({ queryKey: [scope, 'slots', visit.id], queryFn: () => api.slots({ visitId: visit.id }) });
  const move = useMutation({
    mutationFn: (at: CabinetSlot) => api.move(visit.id, at, visit.version),
    onSuccess: (_, at) => onDone(`Визит перенесён на ${whenText(at.start)}`),
    onError: () => {
      setSlot(null);
      void slots.refetch();
    },
  });
  return (
    <>
      <BackButton onClick={onBack}>К моим визитам</BackButton>
      <h1>Перенос визита</h1>
      <p>
        Сейчас: {whenText(visit.start)}, {doctorOf(info, visit.doctorId)?.fullName}. <span className={s.muted}>Врач останется тем же.{visit.byPlan && ' Это визит по плану лечения, поэтому перенести его можно только на более поздний срок.'}</span>
      </p>
      {move.error && <Problem error={move.error} />}
      {slots.data ? (
        <SlotPicker
          days={slots.data}
          info={info}
          value={slot}
          onChange={(x) => {
            setSlot(x);
            move.reset();
          }}
        />
      ) : slots.error ? (
        <Problem error={slots.error} onRetry={() => void slots.refetch()} />
      ) : (
        <Loading what="Ищем свободное время" />
      )}
      {slot && (
        <div className={s.bar}>
          <span>{whenText(slot.start)}</span>
          <Button variant="primary" size="lg" disabled={move.isPending} onClick={() => move.mutate(slot)}>
            Перенести сюда
          </Button>
        </div>
      )}
    </>
  );
}
