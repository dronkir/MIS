import { useState } from 'react';
import { api } from '../../data/api';
import type { PricelistView } from '../../data/contract';
import { usePricelistMutation } from '../../data/queries';
import { KIND_LABEL, type PricelistService, type ServiceInput } from '../../domain/pricelist';
import { SPECIALTIES } from '../../domain/staff';
import type { IdsKind } from '../../domain/types';
import { Button, Card, SelectField, TextArea, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** Карточка услуги. Пустые поля допустимы у черновика: выдумывать данные ради сохранения не нужно. */
export function ServiceForm({ view, service, onDone }: { view: PricelistView; service?: PricelistService; onDone: (createdId?: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    code: service?.code ?? '',
    name: service?.name ?? '',
    categoryId: service?.categoryId ?? '',
    nmuCode: service?.nmuCode ?? '',
    duration: service?.durationMin === undefined ? '' : String(service.durationMin),
    idsKind: (service?.idsKind ?? '') as IdsKind | '',
    specialty: service?.specialty ?? '',
    consultation: service?.consultation ?? false,
    summary: service?.summary ?? '',
    doctorNote: service?.doctorNote ?? '',
    includes: service?.includes.join('\n') ?? '',
  }));
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  /** Версия, с которой открыли форму: чужая правка за это время не должна потеряться. */
  const [version] = useState(service?.version ?? 0);
  const save = usePricelistMutation(async (input: ServiceInput) => {
    if (!service) return (await api.createService(input)).id;
    await api.updateService(service.id, version, input);
    return undefined;
  });
  const durationOk = f.duration === '' || (/^\d{1,3}$/.test(f.duration) && Number(f.duration) <= 480);

  const submit = () =>
    save.mutate(
      {
        code: f.code.trim() || undefined,
        name: f.name,
        categoryId: f.categoryId,
        nmuCode: f.nmuCode.trim() || undefined,
        durationMin: f.duration === '' ? undefined : Number(f.duration),
        idsKind: f.idsKind || undefined,
        specialty: f.specialty || undefined,
        consultation: f.consultation,
        summary: f.summary.trim() || undefined,
        doctorNote: f.doctorNote.trim() || undefined,
        includes: f.includes.split('\n'),
      },
      {
        onSuccess: (id) => {
          toast.notify(service ? 'Услуга сохранена.' : 'Черновик создан. Назначьте цену.');
          onDone(id);
        },
        onError: toast.fail,
      },
    );

  return (
    <Card accent aria-labelledby="service-form">
      <h2 id="service-form">{service ? 'Изменить услугу' : 'Новая услуга'}</h2>
      <TextField label="Название *" value={f.name} maxLength={300} onChange={(e) => set({ name: e.target.value })} autoFocus />
      <div className={s.grid}>
        <SelectField label="Раздел *" value={f.categoryId} onChange={(e) => set({ categoryId: e.target.value })} hint="Новый раздел добавьте на вкладке «Разделы».">
          <option value="">— выберите —</option>
          {view.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectField>
        <TextField label="Код клиники" value={f.code} maxLength={30} onChange={(e) => set({ code: e.target.value })} />
        <TextField label="Код НМУ (804н)" value={f.nmuCode} placeholder="A16.07.002" onChange={(e) => set({ nmuCode: e.target.value })} />
        <TextField
          label="Длительность, мин"
          inputMode="numeric"
          value={f.duration}
          onChange={(e) => set({ duration: e.target.value.trim() })}
          error={durationOk ? undefined : 'От 0 до 480'}
          hint="0 — внутри визита, например анестезия."
        />
        <SelectField label="Вид вмешательства" value={f.idsKind} onChange={(e) => set({ idsKind: e.target.value as IdsKind | '' })} hint="Определяет, какое ИДС подпишет пациент.">
          <option value="">— не указан —</option>
          {(Object.keys(KIND_LABEL) as IdsKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </SelectField>
        <SelectField label="Специализация врача" value={f.specialty} onChange={(e) => set({ specialty: e.target.value })} hint="Если не следует из вида вмешательства.">
          <option value="">— по виду вмешательства —</option>
          {SPECIALTIES.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </SelectField>
      </div>
      <label className={s.checkRow}>
        <input type="checkbox" checked={f.consultation} onChange={(e) => set({ consultation: e.target.checked })} />
        Консультация: можно оказать без подписанного плана лечения
      </label>
      <TextArea label="Что входит в услугу" rows={5} value={f.includes} onChange={(e) => set({ includes: e.target.value })} hint="Каждый пункт с новой строки. Видит пациент, цен у состава нет." />
      <TextField label="Кратко для пациента" value={f.summary} maxLength={300} onChange={(e) => set({ summary: e.target.value })} />
      <TextField label="Подсказка врачу" value={f.doctorNote} maxLength={500} onChange={(e) => set({ doctorNote: e.target.value })} hint="В печать не идёт." />
      <div className={s.formActions}>
        <Button variant="primary" disabled={!f.name.trim() || !f.categoryId || !durationOk || save.isPending} onClick={submit}>
          {service ? 'Сохранить' : 'Создать черновик'}
        </Button>
        <Button variant="ghost" onClick={() => onDone()}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
