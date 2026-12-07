import { useSearchParams, Link } from 'react-router';
import { useSession } from '../../app/session';
import { usePatients } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Empty, ErrorState, LinkButton, Loading, PageHeader, Table, TextField, useDebounced } from '../../ui';

export function PatientsPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const { can } = useSession();
  const list = usePatients(useDebounced(q));

  return (
    <>
      <PageHeader title="Пациенты" actions={can('appointment.create') && <LinkButton to="/booking" variant="primary">+ Записать нового</LinkButton>} />
      <div role="search">
        <TextField
          label="Поиск по части ФИО или телефона"
          type="search"
          value={q}
          onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })}
          autoFocus
        />
      </div>
      {list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.data?.length === 0 ? (
        <Empty>Никого не нашли.</Empty>
      ) : (
        <Table caption="Результаты поиска пациентов">
          <thead>
            <tr>
              <th>ФИО</th>
              <th>Телефон</th>
              <th>Дата рождения</th>
              <th>Карта</th>
              <th>Баланс</th>
            </tr>
          </thead>
          <tbody>
            {list.data!.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/patients/${p.id}`}>{p.fullName}</Link>
                </td>
                <td>{p.phone}</td>
                <td>{formatDate(p.birthDate)}</td>
                <td>№ {p.cardNo}</td>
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
