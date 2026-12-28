import { useState } from 'react';
import { useSession } from '../../app/session';
import { DATA_SOURCE } from '../../data/api';
import { fatal } from '../../data/connection';
import { useDirectory } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { groupByCategory } from '../../domain/services';
import type { Service } from '../../domain/types';
import { Button, Callout, Empty, ErrorState, Loading, numClass, Table, TextField } from '../../ui';
import s from '../shared/backoffice.module.css';
import { IncludesList, IncludesToggle, useIncludesToggle } from '../shared/ServiceIncludes';

/** Прейскурант для чтения: администратор и оператор отвечают пациенту, сколько стоит услуга и что в неё входит. */
export function PriceView() {
  const { switchRole } = useSession();
  const dir = useDirectory();
  const [query, setQuery] = useState('');
  if (dir.isLoading) return <Loading />;
  if (fatal(dir.error) || !dir.data) return <ErrorState error={dir.error} />;

  const q = query.trim().toLowerCase();
  const groups = groupByCategory(dir.data.services.filter((x) => !q || x.name.toLowerCase().includes(q) || x.code.toLowerCase().includes(q)));
  return (
    <div className={s.panel}>
      <Callout tone="info" title="Здесь только просмотр">
        <span>Цены, состав и длительность услуг меняет управляющая в этом же разделе.</span>
        {DATA_SOURCE === 'demo' && (
          <div>
            <Button onClick={() => switchRole('manager')}>Демо: открыть как управляющая</Button>
          </div>
        )}
      </Callout>
      <div className={s.toolbar}>
        <TextField label="Поиск" type="search" placeholder="Код или название" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {groups.length === 0 ? (
        <Empty>{q ? 'Ничего не найдено.' : 'Действующих услуг пока нет.'}</Empty>
      ) : (
        <Table caption="Действующие услуги">
          <thead>
            <tr>
              <th>Код</th>
              <th>Услуга</th>
              <th className={numClass}>Длительность</th>
              <th className={numClass}>Цена</th>
            </tr>
          </thead>
          {groups.map(([name, list]) => (
            <tbody key={name}>
              <tr>
                <th colSpan={4} scope="rowgroup">
                  {name}
                </th>
              </tr>
              {list.map((x) => (
                <Row key={x.id} service={x} />
              ))}
            </tbody>
          ))}
        </Table>
      )}
    </div>
  );
}

function Row({ service: x }: { service: Service }) {
  const includes = useIncludesToggle();
  return (
    <tr>
      <td className={s.code}>{x.code}</td>
      <td>
        <span className={s.strong}>{x.name}</span>
        <div>
          <IncludesToggle items={x.includes} open={includes.open} controls={includes.id} onToggle={includes.toggle} serviceName={x.name} />
        </div>
        {includes.open && <IncludesList items={x.includes} id={includes.id} />}
      </td>
      <td className={numClass}>{x.durationMin === 0 ? 'внутри визита' : `${x.durationMin} мин`}</td>
      <td className={numClass}>{formatKop(x.priceKop)}</td>
    </tr>
  );
}
