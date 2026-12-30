import { useState } from 'react';
import { api } from '../../data/api';
import { useOperationalMutation, usePlanTemplates } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { teethText } from '../../domain/plan';
import { OTHER_CATEGORY } from '../../domain/services';
import type { Service, TreatmentPlan } from '../../domain/types';
import { Button, Card, controlClass, SelectField, Segmented, useToast } from '../../ui';
import { ServicePicker, type ServiceOption } from '../booking/ServicePicker';
import { NoToothNote } from '../shared/NoToothNote';
import { IncludesList } from '../shared/ServiceIncludes';
import s from './plan.module.css';

/** Прейскурант одним списком по алфавиту: раздел и код остаются подсказкой, по ним тоже можно искать. */
export const planOptions = (services: Service[]): ServiceOption[] =>
  services
    .filter((x) => !x.archived)
    .sort((x, y) => x.name.localeCompare(y.name, 'ru'))
    .map((x) => ({ key: x.id, group: '', label: x.name, search: `${x.code} ${x.category ?? OTHER_CATEGORY}`, note: `${x.category ?? OTHER_CATEGORY} · ${formatKop(x.priceKop)}` }));

export function AddServices({
  plan,
  services,
  visitId,
  picked,
  onPicked,
  stagesHidden,
}: {
  plan: TreatmentPlan;
  services: Service[];
  visitId?: string;
  picked: number[];
  onPicked: (teeth: number[]) => void;
  stagesHidden: boolean;
}) {
  const toast = useToast();
  const templates = usePlanTemplates(true).data ?? [];
  const [serviceId, setServiceId] = useState('');
  const [stagePicked, setStage] = useState('');
  const [newStage, setNewStage] = useState('');
  const [mode, setMode] = useState<'each' | 'one'>('each');
  const [templateId, setTemplateId] = useState('');
  const stage = plan.stages.includes(stagePicked) ? stagePicked : plan.stages[0];
  const svc = services.find((x) => x.id === serviceId);
  const template = templates.find((x) => x.id === templateId);
  const one = mode === 'one' || picked.length < 2;
  const count = one ? 1 : picked.length;
  const waits = plan.agreedAt ? ' Ждёт подписи пациента под изменением плана.' : '';

  const add = useOperationalMutation(async () => {
    if (one) return api.addPlanItem(plan.id, stage, serviceId, teethText(picked), visitId);
    // Добавленный зуб сразу снимается с выбора: если связь оборвётся, повтор не задвоит услуги.
    let left = [...picked].sort((x, y) => x - y);
    for (const n of left) {
      await api.addPlanItem(plan.id, stage, serviceId, String(n), visitId);
      left = left.filter((x) => x !== n);
      onPicked(left);
    }
  });
  const addStage = useOperationalMutation((title: string) => api.addPlanStage(plan.id, title));
  const apply = useOperationalMutation(() => api.applyPlanTemplate(plan.id, templateId, picked, visitId));
  const removeTemplate = useOperationalMutation(() => api.deletePlanTemplate(templateId));
  const needsTeeth = Boolean(template?.items.some((i) => i.perTooth)) && picked.length === 0;

  return (
    <Card aria-labelledby="add-title">
      <h2 id="add-title">Добавить услуги в план</h2>
      <div className={s.addForm}>
        <div className={s.toothRow}>
          <span>
            Зубы: <b>{picked.length > 0 ? teethText(picked) : 'не выбраны'}</b>
          </span>
          {picked.length === 0 && <span className={s.muted}>Отметьте на формуле выше, можно несколько сразу</span>}
          {picked.length > 1 && (
            <Segmented
              legend="Как добавить"
              hideLegend
              value={mode}
              onChange={setMode}
              options={[
                { value: 'each', label: 'Услуга на каждый зуб' },
                { value: 'one', label: 'Одна услуга на все зубы' },
              ]}
            />
          )}
        </div>
        <ServicePicker label="Услуга: название, раздел или код" name="plan-service" limit={500} options={planOptions(services)} value={serviceId} onChange={setServiceId} />
        {!stagesHidden && (
          <SelectField label="Этап" value={stage} onChange={(e) => setStage(e.target.value)}>
            {plan.stages.map((st) => (
              <option key={st}>{st}</option>
            ))}
          </SelectField>
        )}
        {svc && !svc.consultation && picked.length === 0 && <NoToothNote />}
        {svc?.includes && svc.includes.length > 0 && (
          <div>
            <span className={s.muted}>{formatKop(svc.priceKop)} за одну услугу. Что входит:</span>
            <IncludesList items={svc.includes} />
          </div>
        )}
        <div className={s.toothRow}>
          <Button
            variant="primary"
            disabled={!svc || add.isPending}
            onClick={() =>
              add.mutate(undefined, {
                onSuccess: () => {
                  toast.notify(`${count > 1 ? `Добавлено услуг: ${count}.` : 'Услуга добавлена в план.'}${waits}`);
                  setServiceId('');
                  onPicked([]);
                },
                onError: toast.fail,
              })
            }
          >
            {svc && count > 1 ? `Добавить: ${count} × ${formatKop(svc.priceKop)} = ${formatKop(count * svc.priceKop)}` : 'Добавить'}
          </Button>
        </div>

        <div className={s.stageRow}>
          <label className={s.grow}>
            <span className="visually-hidden">Мой шаблон</span>
            <select className={controlClass} value={templateId} disabled={templates.length === 0} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">{templates.length > 0 ? 'Добавить из моего шаблона…' : 'Шаблонов пока нет: соберите план и нажмите «Сохранить как шаблон»'}</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
          <Button
            disabled={!template || needsTeeth || apply.isPending}
            onClick={() =>
              apply.mutate(undefined, {
                onSuccess: (r) => {
                  toast.notify(`Добавлено услуг: ${r.added}.${r.skipped.length > 0 ? ` Нет в прейскуранте: ${r.skipped.join(', ')}.` : ''}${waits}`);
                  setTemplateId('');
                  onPicked([]);
                },
                onError: toast.fail,
              })
            }
          >
            Добавить из шаблона
          </Button>
          {template && (
            <Button variant="ghost" disabled={removeTemplate.isPending} onClick={() => removeTemplate.mutate(undefined, { onSuccess: () => setTemplateId(''), onError: toast.fail })}>
              Удалить шаблон
            </Button>
          )}
        </div>
        {template && (
          <span className={s.muted}>
            В шаблоне: {template.items.map((i) => i.name).join('; ')}.{needsTeeth ? ' Сначала выберите зубы на формуле.' : ''}
          </span>
        )}

        <div className={s.stageRow}>
          <label className={s.grow}>
            <span className="visually-hidden">Новый этап</span>
            <input className={controlClass} placeholder="Новый этап, например «Ортопедия»" value={newStage} onChange={(e) => setNewStage(e.target.value)} />
          </label>
          <Button
            disabled={!newStage.trim() || addStage.isPending}
            onClick={() =>
              addStage.mutate(newStage, {
                onSuccess: () => {
                  setStage(newStage.trim());
                  setNewStage('');
                },
                onError: toast.fail,
              })
            }
          >
            Добавить этап
          </Button>
        </div>
      </div>
    </Card>
  );
}
