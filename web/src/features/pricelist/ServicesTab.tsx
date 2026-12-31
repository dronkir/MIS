import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { PricelistView } from '../../data/contract';
import { useDirectory, usePricelistMutation } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { KIND_LABEL, type PricelistService, STATE_LABEL, type ServiceState } from '../../domain/pricelist';
import { providersOf } from '../../domain/services';
import { formatDate } from '../../domain/time';
import { Badge, Button, Empty, Modal, numClass, Segmented, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { IncludesList, IncludesToggle, useIncludesToggle } from '../shared/ServiceIncludes';
import { PriceModal } from './PriceModal';
import { ServiceForm } from './ServiceForm';

const FILTER_LABEL: Record<ServiceState, string> = { active: 'Действуют', draft: 'Черновики', archived: 'Архив' };

export function ServicesTab({ view }: { view: PricelistView }) {
  const toast = useToast();
  const count = (state: ServiceState) => view.services.filter((x) => x.state === state).length;
  const [state, setState] = useState<ServiceState>(() => (count('active') === 0 && count('draft') > 0 ? 'draft' : 'active'));
  const [query, setQuery] = useState('');
  /** Услуга в форме; 'new' — новая. */
  const [editing, setEditing] = useState<string>();
  const [pricing, setPricing] = useState<string>();
  const [archiving, setArchiving] = useState<PricelistService>();
  const activate = usePricelistMutation(api.activateServices);
  const archive = usePricelistMutation(api.archiveService);

  const q = query.trim().toLowerCase();
  const rows = view.services.filter((x) => x.state === state && (!q || x.name.toLowerCase().includes(q) || x.code?.toLowerCase().includes(q) || x.nmuCode?.toLowerCase().includes(q)));
  const ready = view.services.filter((x) => x.state === 'draft' && x.missing.length === 0);
  const groups = view.categories.map((c) => ({ c, list: rows.filter((x) => x.categoryId === c.id) })).filter((g) => g.list.length > 0);
  const edited = view.services.find((x) => x.id === editing);
  const priced = view.services.find((x) => x.id === pricing);

  const turnOn = (ids: string[]) =>
    activate.mutate(ids, { onSuccess: () => toast.notify(ids.length === 1 ? 'Услуга действует: её можно выбрать в записи и плане.' : `Включено услуг: ${ids.length}.`), onError: toast.fail });

  return (
    <>
      <div className={s.toolbar}>
        <Segmented
          legend="Состояние"
          value={state}
          onChange={setState}
          options={(Object.keys(FILTER_LABEL) as ServiceState[]).map((value) => ({ value, label: `${FILTER_LABEL[value]} (${count(value)})` }))}
        />
        <TextField label="Поиск" type="search" placeholder="Код или название" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className={s.toolbarEnd}>
          {state === 'draft' && ready.length > 0 && (
            <Button disabled={activate.isPending} onClick={() => turnOn(ready.map((x) => x.id))}>
              Включить заполненные ({ready.length})
            </Button>
          )}
          <Button variant="primary" disabled={editing === 'new'} onClick={() => setEditing('new')}>
            + Услуга
          </Button>
        </div>
      </div>
      {state === 'active' && <span className={s.muted}>«Изменить»: название, состав и длительность. «Цена»: новая цена с нужной даты и история цен.</span>}
      {state === 'draft' && <span className={s.muted}>Черновики не видны в записи и плане лечения. Чтобы включить услугу, заполните код, цену, длительность и вид вмешательства.</span>}

      {editing === 'new' && (
        <ServiceForm
          view={view}
          onDone={(id) => {
            setEditing(undefined);
            if (!id) return;
            setState('draft');
            setQuery('');
            setPricing(id);
          }}
        />
      )}
      {edited && <ServiceForm key={edited.id} view={view} service={edited} onDone={() => setEditing(undefined)} />}

      {groups.length === 0 ? (
        <Empty>{q ? 'Ничего не найдено.' : state === 'active' ? 'Действующих услуг нет: заполните черновики или загрузите прейскурант из Excel.' : 'Здесь пусто.'}</Empty>
      ) : (
        <Table caption={`Услуги: ${FILTER_LABEL[state]}`}>
          <thead>
            <tr>
              <th>Код</th>
              <th>Услуга</th>
              <th>Вид, время</th>
              <th className={numClass}>Цена</th>
              <th>Состояние</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          {groups.map(({ c, list }) => (
            <tbody key={c.id}>
              <tr>
                <th colSpan={6} scope="rowgroup">
                  {c.name}
                </th>
              </tr>
              {list.map((x) => (
                <Row
                  key={x.id}
                  service={x}
                  busy={activate.isPending}
                  onEdit={() => setEditing(x.id)}
                  onPrice={() => setPricing(x.id)}
                  onActivate={() => turnOn([x.id])}
                  onArchive={() => setArchiving(x)}
                />
              ))}
            </tbody>
          ))}
        </Table>
      )}

      {priced && <PriceModal key={priced.id} service={priced} onClose={() => setPricing(undefined)} />}
      <Modal open={Boolean(archiving)} title="Убрать услугу в архив?" onClose={() => setArchiving(undefined)}>
        <p>«{archiving?.name}» больше нельзя будет выбрать в записи и плане. В уже составленных планах и прошлых визитах она останется с прежней ценой. Услугу можно вернуть.</p>
        <div className={s.formActions}>
          <Button
            variant="danger"
            disabled={archive.isPending}
            onClick={() =>
              archive.mutate(archiving!.id, {
                onSuccess: () => {
                  toast.notify('Услуга в архиве.');
                  setArchiving(undefined);
                },
                onError: toast.fail,
              })
            }
          >
            В архив
          </Button>
          <Button variant="ghost" onClick={() => setArchiving(undefined)}>
            Отмена
          </Button>
        </div>
      </Modal>
    </>
  );
}

function Row({ service: x, busy, onEdit, onPrice, onActivate, onArchive }: { service: PricelistService; busy: boolean; onEdit: () => void; onPrice: () => void; onActivate: () => void; onArchive: () => void }) {
  const { today } = useSession();
  const includes = useIncludesToggle();
  const dir = useDirectory().data;
  const service = dir?.services.find((v) => v.id === x.id);
  const doctors = service && dir ? providersOf(service, dir.employees) : [];
  const next = x.prices.filter((p) => p.from > today).at(-1);
  const time = x.durationMin === undefined ? '' : x.durationMin === 0 ? 'внутри визита' : `${x.durationMin} мин`;
  return (
    <tr>
      <td className={s.code}>
        {x.code ?? '—'}
        {x.nmuCode && <span className={s.muted}>НМУ {x.nmuCode}</span>}
      </td>
      <td>
        <span className={s.strong}>{x.name}</span>
        {x.consultation && <span className={s.muted}>Консультация: можно без плана лечения</span>}
        <div>
          <IncludesToggle items={x.includes} open={includes.open} controls={includes.id} onToggle={includes.toggle} serviceName={x.name} />
        </div>
        {includes.open && <IncludesList items={x.includes} id={includes.id} />}
      </td>
      <td>
        {x.idsKind ? KIND_LABEL[x.idsKind] : '—'}
        <span className={s.muted}>{[time, x.specialty].filter(Boolean).join(', ')}</span>
        {x.state === 'active' && service && service.durationMin > 0 && (
          <span className={s.muted}>{doctors.length > 0 ? `Врачи: ${doctors.map((d) => d.shortName).join(', ')}` : 'Никто не оказывает: отметьте услугу у врача в разделе «Сотрудники».'}</span>
        )}
      </td>
      <td className={numClass}>
        {x.priceKop === undefined ? '—' : formatKop(x.priceKop)}
        {next && (
          <span className={s.muted}>
            с {formatDate(next.from)}: {formatKop(next.priceKop)}
          </span>
        )}
      </td>
      <td>
        <Badge tone={x.state === 'active' ? 'ok' : x.state === 'draft' ? 'warn' : 'neutral'}>{STATE_LABEL[x.state]}</Badge>
        {x.state === 'draft' && x.missing.length > 0 && <span className={s.muted}>Не хватает: {x.missing.join(', ')}</span>}
        {x.state !== 'archived' && x.warnings.length > 0 && <span className={s.muted}>Проверьте: {x.warnings.join(', ')}</span>}
      </td>
      <td>
        <div className={s.rowActions}>
          {x.state !== 'archived' && (
            <>
              <Button onClick={onEdit} aria-label={`Изменить: ${x.name}`}>
                Изменить
              </Button>
              <Button onClick={onPrice} aria-label={`Цена: ${x.name}`}>
                Цена
              </Button>
            </>
          )}
          {x.state !== 'active' && (
            <Button variant="ghost" disabled={busy || x.missing.length > 0} onClick={onActivate} aria-label={`${x.state === 'draft' ? 'Включить' : 'Вернуть'}: ${x.name}`}>
              {x.state === 'draft' ? 'Включить' : 'Вернуть'}
            </Button>
          )}
          {x.state !== 'archived' && (
            <Button variant="ghost" onClick={onArchive} aria-label={`В архив: ${x.name}`}>
              В архив
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}
