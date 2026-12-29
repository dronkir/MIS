import { useState } from 'react';
import { useSession } from '../../app/session';
import { DATA_SOURCE } from '../../data/api';
import { fatal } from '../../data/connection';
import type { PaySchemeRow, PaySchemesView } from '../../data/contract';
import { usePaySchemes } from '../../data/queries';
import { employeeTarget, monthStartText, type PayTarget, schemeText, versionFor } from '../../domain/payroll';
import { Badge, Button, Callout, Empty, ErrorState, Loading, Rules, SelectField, Table } from '../../ui';
import shared from '../shared/backoffice.module.css';
import s from './payroll.module.css';
import { SchemeForm } from './SchemeForm';


export function SchemesTab() {
  const { can } = useSession();
  const canEdit = can('payroll.manage');
  const schemes = usePaySchemes();
  const [editing, setEditing] = useState<PayTarget>();
  if (schemes.isLoading) return <Loading />;
  if (fatal(schemes.error) || !schemes.data) return <ErrorState error={schemes.error} />;
  const view = schemes.data;
  const missing = view.positions.filter((p) => p.people.length > 0 && !versionFor(p.versions, view.month)?.scheme);
  const free = view.employees.filter((e) => !view.personal.some((p) => p.target === employeeTarget(e.id)));

  return (
    <>
      {DATA_SOURCE === 'demo' && <Callout tone="warn">Ставки и проценты здесь условные. Настоящие условия клиники нужно внести вместо них.</Callout>}
      {missing.length > 0 && <Callout tone="danger">Схема не настроена: {missing.map((p) => p.label).join(', ')}. Без неё расчёт не отправить на проверку.</Callout>}
      <Rules title="Как работают схемы">
        <ul>
          <li>Схема должности действует на всех, у кого нет личных условий. Правила в схеме складываются.</li>
          <li>Новая схема действует с первого числа выбранного месяца. Месяцы, отправленные на проверку, не пересчитываются.</li>
          <li>Часы, дни и смены берутся из утверждённого табеля, выручка и визиты из закрытых приёмов.</li>
          <li>Все суммы до вычета НДФЛ. Отпускные и больничные считает бухгалтер.</li>
        </ul>
      </Rules>

      {editing && canEdit && <SchemeForm key={editing} view={view} target={editing} onDone={() => setEditing(undefined)} />}

      <section className={shared.panel} aria-labelledby="pay-positions">
        <h2 id="pay-positions" className={s.h2}>
          По должностям
        </h2>
        <SchemeTable caption="Схемы оплаты по должностям" rows={view.positions} view={view} onEdit={canEdit ? setEditing : undefined} />
      </section>

      <section className={shared.panel} aria-labelledby="pay-personal">
        <div className={shared.toolbar}>
          <h2 id="pay-personal" className={s.h2}>
            Личные условия
          </h2>
          {canEdit && (
            <div className={shared.toolbarEnd}>
              <SelectField label="Задать личные условия" value="" onChange={(e) => e.target.value && setEditing(employeeTarget(e.target.value))}>
                <option value="">— выберите сотрудника —</option>
                {free.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}, {e.positionText.toLowerCase()}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
        </div>
        {view.personal.length === 0 ? <Empty>Все считаются по схеме своей должности.</Empty> : <SchemeTable caption="Личные условия сотрудников" rows={view.personal} view={view} onEdit={canEdit ? setEditing : undefined} personal />}
      </section>
    </>
  );
}

function SchemeTable({ caption, rows, view, onEdit, personal }: { caption: string; rows: PaySchemeRow[]; view: PaySchemesView; onEdit?: (t: PayTarget) => void; personal?: boolean }) {
  return (
    <Table caption={caption}>
      <thead>
        <tr>
          <th>{personal ? 'Сотрудник' : 'Должность'}</th>
          <th>Как считается</th>
          <th>Действует</th>
          {onEdit && (
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const now = versionFor(r.versions, view.month);
          const future = r.versions.filter((v) => v.from > view.month);
          return (
            <tr key={r.target}>
              <td>
                <span className={shared.strong}>{r.label}</span>
                <span className={shared.muted}>{personal ? r.positionText : r.people.join(', ') || 'У всех личные условия'}</span>
              </td>
              <td>
                {now?.scheme ? (
                  <ul className={shared.list}>
                    {schemeText(now.scheme).map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : personal ? (
                  'По схеме должности'
                ) : (
                  <Badge tone="danger">Не настроена</Badge>
                )}
                {future.map((v) => (
                  <span key={v.from} className={shared.muted}>
                    С {monthStartText(v.from)}: {v.scheme ? schemeText(v.scheme).join('; ') : 'по схеме должности'}
                  </span>
                ))}
              </td>
              <td>
                {now && (
                  <>
                    с {monthStartText(now.from)}
                    <span className={shared.muted}>{now.who}</span>
                  </>
                )}
              </td>
              {onEdit && (
                <td>
                  <div className={shared.rowActions}>
                    <Button onClick={() => onEdit(r.target)} aria-label={`Настроить: ${r.label}`}>
                      Настроить
                    </Button>
                  </div>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
