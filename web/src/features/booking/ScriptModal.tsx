import { useState } from 'react';
import { api } from '../../data/api';
import { useOperationalMutation } from '../../data/queries';
import { Button, Modal, useToast } from '../../ui';
import s from './booking.module.css';

export interface Script {
  appointmentId: string;
  lines: string[];
  version: number;
}

/** Замечание 7: обязательный текст после записи. Окно закрывается только отметкой, она уходит в журнал действий. */
export function ScriptModal({ appointmentId, lines, version, onDone }: Script & { onDone: () => void }) {
  const toast = useToast();
  const [read, setRead] = useState(false);
  const ack = useOperationalMutation(() => api.acknowledgeScript(appointmentId, version));
  return (
    <Modal open blocking title="Скажите пациенту">
      <p className={s.muted}>Прочитайте текст пациенту полностью. Окно закроется только после отметки — она сохраняется в журнале действий.</p>
      <div className={s.script} aria-live="polite">
        {lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
      </div>
      <label className={s.scriptCheck}>
        <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} />
        Я озвучил(а) пациенту этот текст
      </label>
      <Button variant="primary" size="lg" disabled={!read || ack.isPending} onClick={() => ack.mutate(undefined, { onSuccess: onDone, onError: toast.fail })}>
        Готово
      </Button>
    </Modal>
  );
}
