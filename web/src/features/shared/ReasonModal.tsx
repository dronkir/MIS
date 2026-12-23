import { useState } from 'react';
import { Button, Modal, TextField, useToast } from '../../ui';
import s from './backoffice.module.css';

/** Отмена или отклонение с обязательной причиной. Записи не удаляются, причина остаётся в журнале. */
export function ReasonModal({
  title,
  text,
  action,
  onClose,
  run,
}: {
  title: string;
  text: string;
  action: string;
  onClose: () => void;
  run: (reason: string) => Promise<unknown>;
}) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await run(reason);
      toast.notify('Готово. Причина сохранена.');
      onClose();
    } catch (e) {
      toast.fail(e);
      setBusy(false);
    }
  };
  return (
    <Modal open title={title} onClose={onClose}>
      <p>{text}</p>
      <TextField label="Причина *" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      <div className={s.formActions}>
        <Button variant="danger" disabled={!reason.trim() || busy} onClick={submit}>
          {action}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
