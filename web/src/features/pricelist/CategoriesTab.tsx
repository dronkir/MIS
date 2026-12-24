import { useState } from 'react';
import { api } from '../../data/api';
import type { PricelistView } from '../../data/contract';
import { usePricelistMutation } from '../../data/queries';
import { type Direction, DIRECTION_LABEL, type ServiceCategory } from '../../domain/pricelist';
import { Badge, Button, Card, Empty, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

export function CategoriesTab({ view }: { view: PricelistView }) {
  const [editing, setEditing] = useState<ServiceCategory | 'new'>();
  return (
    <>
      <div className={s.toolbar}>
        <span className={s.muted}>По направлению раздела считается выручка в отчётах.</span>
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setEditing('new')}>
            + Раздел
          </Button>
        </div>
      </div>
      {editing && <CategoryForm key={editing === 'new' ? 'new' : editing.id} category={editing === 'new' ? undefined : editing} onDone={() => setEditing(undefined)} />}
      {view.categories.length === 0 ? (
        <Empty>Разделов нет. Они появятся и при загрузке из Excel.</Empty>
      ) : (
        <Table caption="Разделы прейскуранта">
          <thead>
            <tr>
              <th>Раздел</th>
              <th>Направление</th>
              <th className={numClass}>Услуг</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {view.categories.map((c) => (
              <tr key={c.id}>
                <td className={s.strong}>{c.name}</td>
                <td>{c.direction ? DIRECTION_LABEL[c.direction] : <Badge tone="warn">Не указано</Badge>}</td>
                <td className={numClass}>{view.services.filter((x) => x.categoryId === c.id && x.state !== 'archived').length}</td>
                <td>
                  <div className={s.rowActions}>
                    <Button onClick={() => setEditing(c)} aria-label={`Изменить раздел: ${c.name}`}>
                      Изменить
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}

function CategoryForm({ category, onDone }: { category?: ServiceCategory; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(category?.name ?? '');
  const [direction, setDirection] = useState<Direction | ''>(category?.direction ?? '');
  const save = usePricelistMutation(api.saveServiceCategory);
  return (
    <Card accent aria-labelledby="category-form">
      <h2 id="category-form">{category ? 'Изменить раздел' : 'Новый раздел'}</h2>
      <div className={s.grid}>
        <TextField label="Название раздела *" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
        <SelectField label="Направление *" value={direction} onChange={(e) => setDirection(e.target.value as Direction | '')}>
          <option value="">— выберите —</option>
          {(Object.keys(DIRECTION_LABEL) as Direction[]).map((d) => (
            <option key={d} value={d}>
              {DIRECTION_LABEL[d]}
            </option>
          ))}
        </SelectField>
      </div>
      <div className={s.formActions}>
        <Button
          variant="primary"
          disabled={!name.trim() || !direction || save.isPending}
          onClick={() =>
            save.mutate(
              { id: category?.id, name, direction: direction || undefined },
              {
                onSuccess: () => {
                  toast.notify('Раздел сохранён.');
                  onDone();
                },
                onError: toast.fail,
              },
            )
          }
        >
          Сохранить
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
