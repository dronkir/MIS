import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { LeadSource, PricelistView } from '../../data/contract';
import { useDirectory, usePricelistMutation } from '../../data/queries';
import { readSheet } from '../../data/spreadsheet';
import { formatKop, parseRub } from '../../domain/money';
import { parseIcd10 } from '../../domain/pricelistFile';
import { Badge, Button, Callout, Card, numClass, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** АДМ-02, КСС-06: типовые скидки, причины отмен и переносов, источники записи, МКБ-10. */
export function DirectoriesTab({ view }: { view: PricelistView }) {
  const { can } = useSession();
  return (
    <>
      <span className={s.muted}>Значения не удаляются и не переименовываются: на них ссылается история визитов. Ненужное выключите, при опечатке добавьте верное.</span>
      <Reasons view={view} />
      <ValueList id="wl-types" title="Типы задач листа ожидания" item="Тип задачи" values={view.waitlistTaskTypes} addLabel="Новый тип задачи" addButton="Добавить тип" onAdd={api.addWaitlistTaskType} onSet={api.setWaitlistTaskTypeActive} />
      <ValueList
        id="wl-reasons"
        title="Причины снятия с листа ожидания"
        item="Причина"
        hint="Для причины «Другое» сотрудник обязан написать комментарий."
        values={view.waitlistRemoveReasons}
        addLabel="Новая причина снятия"
        addButton="Добавить причину снятия"
        onAdd={api.addWaitlistRemoveReason}
        onSet={api.setWaitlistRemoveReasonActive}
      />
      <ValueList id="sources" title="Источники записи" item="Источник" values={view.leadSources} addLabel="Новый источник" addButton="Добавить источник" onAdd={api.addLeadSource} onSet={api.setLeadSourceActive} />
      {can('discount.approve') && <Discounts />}
      <Icd10 count={view.icd10Count} />
    </>
  );
}

function Toggle({ value, onSet }: { value: Pick<LeadSource, 'name' | 'active'>; onSet: (active: boolean) => Promise<void> }) {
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

/** Простой справочник: название и «действует или выключено». */
function ValueList(props: { id: string; title: string; item: string; hint?: string; values: LeadSource[]; addLabel: string; addButton: string; onAdd: (name: string) => Promise<void>; onSet: (id: string, active: boolean) => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const add = usePricelistMutation(props.onAdd);
  return (
    <Card aria-labelledby={props.id}>
      <h2 id={props.id}>{props.title}</h2>
      {props.hint && <span className={s.muted}>{props.hint}</span>}
      <Table caption={props.title}>
        <thead>
          <tr>
            <th>{props.item}</th>
            <th>Состояние</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {props.values.map((x) => (
            <tr key={x.id}>
              <td>{x.name}</td>
              <td>
                <StateCell active={x.active} />
              </td>
              <td>
                <Toggle value={x} onSet={(active) => props.onSet(x.id, active)} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className={s.toolbar}>
        <TextField label={props.addLabel} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Button disabled={!name.trim() || add.isPending} onClick={() => add.mutate(name, { onSuccess: () => setName(''), onError: toast.fail })}>
          {props.addButton}
        </Button>
      </div>
    </Card>
  );
}

/** Администратор на кассе только выбирает из этого списка. */
function Discounts() {
  const toast = useToast();
  const presets = useDirectory().data?.discountPresets ?? [];
  const [name, setName] = useState('');
  const [percent, setPercent] = useState('');
  const [max, setMax] = useState('');
  const add = usePricelistMutation(api.addDiscountPreset);
  const clear = () => {
    setName('');
    setPercent('');
    setMax('');
  };
  return (
    <Card aria-labelledby="discounts">
      <h2 id="discounts">Типовые скидки</h2>
      <Table caption="Типовые скидки">
        <thead>
          <tr>
            <th>Скидка</th>
            <th className={numClass}>Размер</th>
            <th className={numClass}>Не больше, на визит</th>
            <th>Состояние</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {presets.map((d) => (
            <tr key={d.id}>
              <td>{d.name}</td>
              <td className={numClass}>{d.percent} %</td>
              <td className={numClass}>{d.maxKop ? formatKop(d.maxKop) : 'без предела'}</td>
              <td>
                <StateCell active={d.active} />
              </td>
              <td>
                <Toggle value={d} onSet={(active) => api.setDiscountPresetActive(d.id, active)} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div className={s.toolbar}>
        <TextField label="Новая скидка" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <TextField label="Размер, %" type="number" min={1} max={99} value={percent} onChange={(e) => setPercent(e.target.value)} />
        <TextField label="Не больше, ₽ на визит" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} />
        <Button disabled={!name.trim() || !percent || add.isPending} onClick={() => add.mutate({ name, percent: Number(percent), maxKop: parseRub(max) || undefined }, { onSuccess: clear, onError: toast.fail })}>
          Добавить скидку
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
