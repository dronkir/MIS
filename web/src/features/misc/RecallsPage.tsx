import { useRecalls } from '../../data/queries';
import { formatDate } from '../../domain/time';
import { Empty, LinkButton, Loading, PageHeader, Table } from '../../ui';

/** ДНВ-07: список «Позвонить» — пациенты, которым врач назначил повторный визит, а они не записались. */
export function RecallsPage() {
  const recalls = useRecalls();
  return (
    <>
      <PageHeader title="Позвонить" />
      {recalls.isLoading ? (
        <Loading />
      ) : !recalls.data?.length ? (
        <Empty>Звонить сегодня некому.</Empty>
      ) : (
        <Table caption="Пациенты, которым нужно позвонить">
          <thead>
            <tr>
              <th>Пациент</th>
              <th>Причина</th>
              <th>Срок</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {recalls.data.map((r) => (
              <tr key={r.id}>
                <td>{r.patientName}</td>
                <td>{r.reason}</td>
                <td>{formatDate(r.dueDate)}</td>
                <td>
                  <LinkButton to={`/booking?patient=${r.patientId}`}>Записать</LinkButton>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
