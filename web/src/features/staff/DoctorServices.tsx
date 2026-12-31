import { groupByCategory } from '../../domain/services';
import type { Service } from '../../domain/types';
import { Button, Callout } from '../../ui';
import s from './staff.module.css';

/** Перечень услуг врача. Раздел отмечается целиком, исключения снимаются по одной. */
export function DoctorServices({ services, value, onChange, onSuggest }: { services: Service[]; value: string[]; onChange: (ids: string[]) => void; onSuggest?: () => void }) {
  const chosen = new Set(value);
  const groups = groupByCategory(services);
  const total = groups.flatMap(([, list]) => list);
  const count = total.filter((x) => chosen.has(x.id)).length;
  const put = (ids: string[], on: boolean) => onChange(on ? [...new Set([...value, ...ids])] : value.filter((id) => !ids.includes(id)));
  return (
    <fieldset className={s.roles}>
      <legend>
        Какие услуги оказывает: {count} из {total.length}
      </legend>
      <span>К врачу записывают только на отмеченные услуги. Уже записанные визиты не меняются.</span>
      {onSuggest && (
        <div>
          <Button onClick={onSuggest}>Отметить по специализации</Button>
        </div>
      )}
      {count === 0 && <Callout tone="warn">Услуги не отмечены: оператор КЦ не сможет записать к этому врачу.</Callout>}
      <div className={s.serviceGroups}>
        {groups.map(([name, list]) => {
          const ids = list.map((x) => x.id);
          const on = ids.filter((id) => chosen.has(id)).length;
          return (
            <details key={name} className={s.serviceGroup}>
              <summary>
                <input
                  type="checkbox"
                  aria-label={`Весь раздел: ${name}`}
                  checked={on === ids.length}
                  ref={(el) => {
                    if (el) el.indeterminate = on > 0 && on < ids.length;
                  }}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => put(ids, e.target.checked)}
                />
                <span>{name}</span>
                <span className={s.serviceCount}>
                  {on} из {ids.length}
                </span>
              </summary>
              {list.map((x) => (
                <label key={x.id} className={s.role}>
                  <input type="checkbox" checked={chosen.has(x.id)} onChange={(e) => put([x.id], e.target.checked)} />
                  <span>{x.name}</span>
                </label>
              ))}
            </details>
          );
        })}
      </div>
    </fieldset>
  );
}
