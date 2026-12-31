import { useEffect, useState } from 'react';
import { Link, useNavigationType, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { WaitlistItem } from '../../data/contract';
import { useDirectory, useOperationalMutation, useWaitlist } from '../../data/queries';
import { formatDate } from '../../domain/time';
import type { Employee, MarkerDef } from '../../domain/types';
import {
  Badge,
  Button,
  Card,
  DoctorName,
  Empty,
  ErrorState,
  LinkButton,
  Loading,
  MarkerChips,
  PageHeader,
  Segmented,
  SelectField,
  Table,
  TextField,
  useToast,
} from '../../ui';
import { ANY_DOCTOR, BOOKED, filterWaitlist, type WaitlistFilter } from './filter';
import { parseWaitlistSort, sortWaitlist, WAITLIST_SORTS } from './sort';
import { WaitlistAddForm } from './WaitlistAddForm';
import { RemoveModal, WaitlistDetails, WaitlistOutcome } from './WaitlistParts';
import s from './waitlist.module.css';

/** Лист ожидания (замечание 1, новое требование РАС-09). */
export function WaitlistPage() {
  const dir = useDirectory();
  const { today } = useSession();
  const [adding, setAdding] = useState(false);
  // Окно живёт на странице: строка исчезает из списка раньше, чем покажется сообщение.
  const [removing, setRemoving] = useState<WaitlistItem | null>(null);
  const [url, setUrl] = useSearchParams();
  const navigation = useNavigationType();
  // Роутер меняет адрес с задержкой. Поля живут на своём состоянии, иначе прыгает курсор и теряется быстрый выбор.
  const [params, setParams] = useState(url);
  useEffect(() => {
    // Свои изменения пишем через replace; остальное пришло извне, например повторный клик по меню.
    if (navigation !== 'REPLACE') setParams(url);
  }, [url, navigation]);
  const closed = params.get('view') === 'closed';
  const list = useWaitlist(true, { scope: closed ? 'closed' : 'open' });
  const sort = parseWaitlistSort(params.get('sort'));
  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next);
    setUrl(next, { replace: true });
  };

  if (dir.isLoading) return <Loading what="Загружаю лист ожидания" />;
  if (fatal(list.error) || fatal(dir.error) || !dir.data) return <ErrorState error={list.error ?? dir.error} />;
  const employees = dir.data.employees;
  const working = employees.filter((e) => !e.dismissed);
  const all = list.data ?? [];
  const filter: WaitlistFilter = {
    topic: params.get('q') ?? '',
    taskType: params.get('type') ?? '',
    outcome: closed ? (params.get('outcome') ?? '') : '',
    specialty: params.get('spec') ?? '',
    doctorId: params.get('doctor') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const filtered = Object.values(filter).some(Boolean);
  const rows = sortWaitlist(filterWaitlist(all, filter, employees), sort);
  // В фильтрах и выключенные значения: по ним есть старые задачи.
  const options = (active: string[], used: (string | undefined)[]) => [...new Set([...active, ...used.filter((x) => x !== undefined)])];
  const picked = working.find((e) => e.id === filter.doctorId);

  return (
    <>
      <PageHeader
        title="Лист ожидания"
        actions={
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            + Добавить в лист
          </Button>
        }
      />
      {adding && (
        <Card aria-labelledby="wl-add">
          <h2 id="wl-add">Добавить в лист ожидания</h2>
          <WaitlistAddForm onDone={() => setAdding(false)} />
        </Card>
      )}
      <Segmented
        legend="Задачи"
        options={[
          { value: 'open', label: 'Открытые' },
          { value: 'closed', label: 'Закрытые' },
        ]}
        value={closed ? 'closed' : 'open'}
        onChange={(v) => setParam({ view: v === 'closed' ? v : '', outcome: '', from: '', to: '' })}
      />
      {!list.data ? (
        <Loading what="Загружаю лист ожидания" />
      ) : all.length === 0 ? (
        <Empty>{closed ? 'Закрытых задач ещё нет.' : 'В листе ожидания никого нет.'}</Empty>
      ) : (
        <>
          <div role="search" aria-label="Фильтры листа ожидания" className={s.filters}>
            <TextField label="Тема или комментарий" type="search" value={filter.topic} onChange={(e) => setParam({ q: e.target.value })} placeholder="Например: пломба" />
            <SelectField label="Тип задачи" value={filter.taskType} onChange={(e) => setParam({ type: e.target.value })}>
              <option value="">Все</option>
              {options(dir.data.waitlistTaskTypes, all.map((w) => w.taskType)).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </SelectField>
            {closed && (
              <SelectField label="Чем закончилась" value={filter.outcome} onChange={(e) => setParam({ outcome: e.target.value })}>
                <option value="">Любой итог</option>
                <option value={BOOKED}>Записан на визит</option>
                <optgroup label="Снят с листа">
                  {options(dir.data.waitlistRemoveReasons, all.map((w) => w.closed?.reason)).map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </optgroup>
              </SelectField>
            )}
            <SelectField
              label="Специализация"
              value={filter.specialty}
              onChange={(e) => setParam({ spec: e.target.value, ...(picked && e.target.value && picked.specialty !== e.target.value && { doctor: '' }) })}
            >
              <option value="">Все</option>
              {[...new Set(working.map((e) => e.specialty))].map((sp) => (
                <option key={sp}>{sp}</option>
              ))}
            </SelectField>
            <SelectField
              label="Врач"
              value={filter.doctorId}
              onChange={(e) => setParam({ doctor: e.target.value })}
              hint={picked && `Вместе с теми, кому подойдёт любой ${picked.specialty}.`}
            >
              <option value="">Все врачи</option>
              <option value={ANY_DOCTOR}>Только «Любой врач»</option>
              {working
                .filter((e) => !filter.specialty || e.specialty === filter.specialty)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.shortName}
                  </option>
                ))}
            </SelectField>
            <TextField label={closed ? 'Закрыта с' : 'Период с'} type="date" value={filter.from} onChange={(e) => setParam({ from: e.target.value })} />
            <TextField
              label={closed ? 'Закрыта по' : 'Период по'}
              type="date"
              value={filter.to}
              min={filter.from || undefined}
              onChange={(e) => setParam({ to: e.target.value })}
              error={filter.from && filter.to && filter.to < filter.from ? 'Конец периода раньше начала' : undefined}
            />
          </div>
          {filtered && (
            <div className={s.found} role="status">
              Показано {rows.length} из {all.length}
              <Button variant="ghost" onClick={() => setParam({ q: '', type: '', outcome: '', spec: '', doctor: '', from: '', to: '' })}>
                Сбросить фильтры
              </Button>
            </div>
          )}
          <Segmented legend="Сортировка" options={WAITLIST_SORTS} value={sort} onChange={(v) => setParam({ sort: v === 'date' ? '' : v })} />
          {rows.length === 0 ? (
            <Empty>Под выбранные фильтры никто не подходит.</Empty>
          ) : (
            <Table caption={`${closed ? 'Закрытые задачи' : 'Пациенты, которые ждут записи'}, ${closed && sort === 'date' ? 'последние сверху' : WAITLIST_SORTS.find((o) => o.value === sort)!.caption}.`}>
              <thead>
                <tr>
                  <th>Пациент</th>
                  <th>Тип задачи</th>
                  <th>К кому записать</th>
                  <th>Дата</th>
                  <th>Жалоба и комментарий</th>
                  {closed ? (
                    <th>Чем закончилась</th>
                  ) : (
                    <th>
                      <span className="visually-hidden">Действия</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => (
                  <Row key={w.id} w={w} doctor={employees.find((e) => e.id === w.doctorId)} markers={dir.data!.markers} today={today} onRemove={() => setRemoving(w)} />
                ))}
              </tbody>
            </Table>
          )}
        </>
      )}
      {removing && <RemoveModal w={removing} onClose={() => setRemoving(null)} />}
    </>
  );
}

function Row({ w, doctor, markers, today, onRemove }: { w: WaitlistItem; doctor: Employee | undefined; markers: MarkerDef[]; today: string; onRemove: () => void }) {
  const toast = useToast();
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const move = useOperationalMutation((date: string) => api.moveWaitlistDate(w.id, date));
  const overdue = !w.closed && w.date < today;
  return (
    <tr>
      <td>
        <Link to={`/patients/${w.patientId}`} className={s.name}>
          {w.patientName}
        </Link>
        <div className={s.muted}>{w.patientPhone}</div>
        <MarkerChips codes={w.markers.filter((m) => m !== 'complaint')} defs={markers} max={3} compact />
      </td>
      <td>{w.taskType ?? '—'}</td>
      <td>
        <div className={s.doctor}>
          {doctor ? <DoctorName doctor={doctor} today={today} full /> : <b>Любой врач</b>}
        </div>
        <div className={s.spec}>{w.specialty}</div>
      </td>
      <td>
        {formatDate(w.date)}
        {overdue && (
          <div>
            <Badge tone="warn">Дата прошла</Badge>
          </div>
        )}
      </td>
      <td>
        <WaitlistDetails w={w} />
      </td>
      {w.closed ? (
        <td>
          <WaitlistOutcome w={w} />
        </td>
      ) : (
        <td className={s.actions}>
          {moveTo !== null ? (
            <>
              <TextField
                label="Новая дата"
                type="date"
                value={moveTo}
                min={today}
                onChange={(e) => setMoveTo(e.target.value)}
                error={moveTo && moveTo < today ? 'Эта дата уже прошла' : undefined}
                autoFocus
              />
              <Button
                variant="primary"
                disabled={!moveTo || moveTo < today || moveTo === w.date || move.isPending}
                onClick={() =>
                  move.mutate(moveTo, {
                    onSuccess: () => {
                      // Строка может уйти из списка по фильтру периода, поэтому дату называем в сообщении.
                      toast.notify(`${w.patientName}: дата перенесена на ${formatDate(moveTo)}.`);
                      setMoveTo(null);
                    },
                    onError: toast.fail,
                  })
                }
              >
                Перенести
              </Button>
              <Button variant="ghost" onClick={() => setMoveTo(null)}>
                Отмена
              </Button>
            </>
          ) : (
            <>
              <LinkButton to={`/booking?waitlist=${w.id}&patient=${w.patientId}&date=${overdue ? today : w.date}`}>
                Записать
              </LinkButton>
              <Button onClick={() => setMoveTo(overdue ? '' : w.date)}>Перенести дату</Button>
              <Button variant="danger" onClick={onRemove}>
                Снять с листа
              </Button>
            </>
          )}
        </td>
      )}
    </tr>
  );
}
