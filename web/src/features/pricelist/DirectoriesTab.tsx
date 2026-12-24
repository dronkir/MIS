import { useState } from 'react';
import { api } from '../../data/api';
import type { LeadSource, PricelistView } from '../../data/contract';
import { usePricelistMutation } from '../../data/queries';
import { readSheet } from '../../data/spreadsheet';
import { parseIcd10 } from '../../domain/pricelistFile';
import { Badge, Button, Callout, Card, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** АДМ-02: причины отмен и переносов, источники записи, МКБ-10. */
export function DirectoriesTab({ view }: { view: PricelistView }) {
  return (
    <>
      <span className={s.muted}>Значения не удаляются и не переименовываются: на них ссылается история визитов. Ненужное выключите, при опечатке добавьте верное.</span>
      <Reasons view={view} />
      <Sources view={view} />
      <Icd10 count={view.icd10Count} />
    </>
  );
}

function Toggle({ value, onSet }: { value: LeadSource; onSet: (active: boolean) => Promise<void> }) {
  const toast = useToast();
  const save = usePricelistMutation(onSet);
  return (
    <div className={s.rowActions}>
      <Button variant="ghost" disabled={save.isPending} aria-label={`${value.active ? 'Выключить' : 'Включить'}: ${value.name}`} onClick={() => save.mutate(!value.active, { onError: toast.fail })}>
        {value.active ? 'Выключить' : 'Включить'}
      </Button>
    </div>
  );
}
const StateCell = ({ active }: { active: boolean }) => <Badge tone={active ? 'ok' : 'neutral'}>{active ? 'Действует' : 'Выключено'}</Badge>;

function Reasons({ view }: { view: PricelistView }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [forCancel, setForCancel] = useState(true);
  const [forReschedule, setForReschedule] = useState(true);
  const add = usePricelistMutation(api.addCancelReason);
  return (
    <Card aria-labelledby="reasons">
      <h2 id="reasons">Причины отмены и переноса</h2>
      <Table caption="Причины отмены и переноса">
        <thead>
          <tr>
            <th>Причина</th>
            <th>Где показывается</th>
            <th>Состояние</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {view.cancelReasons.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              <td>{[r.forCancel && 'отмена', r.forReschedule && 'перенос'].filter(Boolean).join(', ')}</td>
              <td>
                <StateCell active={r.active} />
              </td>
              <td>
                <Toggle value={r} onSet={(active) => api.setCancelReasonActive(r.id, active)} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className={s.toolbar}>
        <TextField label="Новая причина" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <label className={s.checkRow}>
          <input type="checkbox" checked={forCancel} onChange={(e) => setForCancel(e.target.checked)} />
          при отмене
        </label>
        <label className={s.checkRow}>
          <input type="checkbox" checked={forReschedule} onChange={(e) => setForReschedule(e.target.checked)} />
          при переносе
        </label>
        <Button disabled={!name.trim() || (!forCancel && !forReschedule) || add.isPending} onClick={() => add.mutate({ name, forCancel, forReschedule }, { onSuccess: () => setName(''), onError: toast.fail })}>
          Добавить причину
        </Button>
      </div>
    </Card>
  );
}

function Sources({ view }: { view: PricelistView }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const add = usePricelistMutation(api.addLeadSource);
  return (
    <Card aria-labelledby="sources">
      <h2 id="sources">Источники записи</h2>
      <Table caption="Источники записи">
        <thead>
          <tr>
            <th>Источник</th>
            <th>Состояние</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {view.leadSources.map((x) => (
            <tr key={x.id}>
              <td>{x.name}</td>
              <td>
                <StateCell active={x.active} />
              </td>
              <td>
                <Toggle value={x} onSet={(active) => api.setLeadSourceActive(x.id, active)} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className={s.toolbar}>
        <TextField label="Новый источник" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Button disabled={!name.trim() || add.isPending} onClick={() => add.mutate(name, { onSuccess: () => setName(''), onError: toast.fail })}>
          Добавить источник
        </Button>
      </div>
    </Card>
  );
}

function Icd10({ count }: { count: number }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const load = usePricelistMutation(api.importIcd10);
  const choose = async (file: File) => {
    setBusy(true);
    try {
      const { rows, problem } = parseIcd10(await readSheet(file));
      if (problem) toast.notify(problem);
      else {
        const r = await load.mutateAsync(rows);
        toast.notify(`МКБ-10: можно выбрать ${r.available}, добавлено ${r.added}, изменено ${r.changed}.`);
      }
    } catch (e) {
      toast.fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card aria-labelledby="icd10">
      <h2 id="icd10">МКБ-10</h2>
      {count === 0 ? <Callout tone="warn">Диагнозы не загружены: врач не сможет закрыть приём.</Callout> : <p>Врач может выбрать диагнозов: {count}.</p>}
      <TextField
        label="Файл справочника .xlsx или .csv"
        type="file"
        accept=".xlsx,.csv"
        disabled={busy}
        hint="Справочник 1.2.643.5.1.13.13.11.1005 с портала НСИ Минздрава (nsi.rosminzdrav.ru). Берутся только K00–K14, Z01.2, Z46.3, S02.5, S03.2."
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void choose(f);
        }}
      />
    </Card>
  );
}
