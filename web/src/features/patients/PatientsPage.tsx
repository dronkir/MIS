import { useSearchParams, Link } from 'react-router';
import { useSession } from '../../app/session';
import { useDirectory, usePatients } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Empty, ErrorState, LinkButton, Loading, MarkerChips, PageHeader, Table, TextField, useDebounced } from '../../ui';
import s from './patient.module.css';

export function PatientsPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const onlyComplaints = params.get('complaints') === '1';
  const { can } = useSession();
  const list = usePatients(useDebounced(q));
  const markerDefs = useDirectory().data?.markers ?? [];

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const rows = (list.data ?? []).filter((p) => !onlyComplaints || p.activeComplaint);
  const withComplaints = (list.data ?? []).filter((p) => p.activeComplaint).length;

  return (
    <>
      <PageHeader title="Пациенты" actions={can('appointment.create') && <LinkButton to="/booking" variant="primary">+ Записать нового</LinkButton>} />
      <div role="search" className={s.searchRow}>
        <TextField label="Поиск по части ФИО или телефона" type="search" value={q} onChange={(e) => set({ q: e.target.value })} autoFocus />
        <label className={s.check}>
          <input type="checkbox" checked={onlyComplaints} onChange={(e) => set({ complaints: e.target.checked ? '1' : '' })} />
          Только с активной жалобой ({withComplaints})
        </label>
      </div>
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : rows.length === 0 ? (
        <Empty>Никого не нашли.</Empty>
      ) : (
        <Table caption="Результаты поиска пациентов. Пациенты с острой болью — в начале списка.">
          <thead>
            <tr>
              <th>ФИО</th>
              <th>Жалоба</th>
              <th>Маркеры</th>
              <th>Телефон</th>
              <th>Дата рождения</th>
              <th>Карта</th>
              <th>Баланс</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className={p.activeComplaint ? (p.activeComplaint.urgency === 'acute' ? s.rowAcute : s.rowComplaint) : undefined}>
                <td>
                  <Link to={`/patients/${p.id}`} className={s.nameLink}>
                    {p.fullName}
                  </Link>
                </td>
                <td className={s.complaintCell}>
                  {p.activeComplaint ? (
                    <>
                      <Badge tone={p.activeComplaint.urgency === 'acute' ? 'danger' : 'warn'}>{p.activeComplaint.urgency === 'acute' ? 'Острая боль' : 'Жалоба'}</Badge>{' '}
                      {p.activeComplaint.text}
                    </>
                  ) : (
                    <span className={s.muted}>—</span>
                  )}
                </td>
                <td>
                  <MarkerChips codes={p.markers.filter((m) => !['complaint', 'complaint_acute', 'debt'].includes(m))} defs={markerDefs} max={3} compact />
                </td>
                <td className={s.nowrap}>{p.phone}</td>
                <td>{formatDate(p.birthDate)}</td>
                <td className={s.nowrap}>№ {p.cardNo}</td>
                <td>
                  {p.debtKop > 0 && <Badge tone="warn">Долг {formatKop(p.debtKop)}</Badge>}
                  {p.advanceKop > 0 && <Badge tone="teal">Аванс {formatKop(p.advanceKop)}</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
