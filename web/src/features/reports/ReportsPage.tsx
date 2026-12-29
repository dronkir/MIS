import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { ReportQuery } from '../../data/contract';
import { useCashShifts, useDirectory, useReport } from '../../data/queries';
import { REPORT_GROUPS, REPORT_VIEWS, reportsFor, type ReportBreakdown, type ReportName } from '../../domain/reports';
import { addDays, formatDate, formatMonth, monthEnd, monthStart, weekStart } from '../../domain/time';
import { Button, Callout, ErrorState, Kpi, Loading, PageHeader, Segmented, SelectField, TabPanel, Tabs, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { PlanModal } from './PlanModal';
import { formatCell, ReportTable } from './ReportTable';
import r from './reports.module.css';

const BREAKDOWNS: { value: ReportBreakdown; label: string }[] = [
  { value: 'doctor', label: 'Врачи' },
  { value: 'direction', label: 'Направления' },
  { value: 'service', label: 'Услуги' },
  { value: 'method', label: 'Способы оплаты' },
  { value: 'patient', label: 'Пациенты' },
  { value: 'day', label: 'Дни' },
];
/** Отчёты, которые строятся за произвольный период. */
const WITH_PERIOD: ReportName[] = ['finance', 'services', 'discounts', 'patients', 'rating', 'revenue', 'load', 'visits', 'my-output', 'materials', 'doctor-kpi'];

/** Отчёты, где можно выбрать одного врача. */
const WITH_DOCTOR: ReportName[] = ['services', 'discounts', 'patients'];
/** Меньше этого числа отчётов группы только мешают: врачу и ассистенту хватает вкладок. */
const GROUPS_FROM = 6;

/** ОТЧ-01…12. Список вкладок зависит от прав: правила в domain/reports.ts, их же проверяет сервер. */
export function ReportsPage() {
  const { can, today } = useSession();
  const params = useParams();
  const navigate = useNavigate();
  const available = reportsFor(can);
  const current = available.find((x) => x.name === params.name) ?? available[0];
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [by, setBy] = useState<ReportBreakdown>('doctor');
  const [viewOf, setViewOf] = useState<Partial<Record<ReportName, string>>>({});
  const [doctorId, setDoctorId] = useState('');
  const [shift, setShift] = useState<number>();
  const [month, setMonth] = useState(today.slice(0, 7));

  if (!current) return <ErrorState error={null} />;
  const { name, group } = current;
  const grouped = available.length >= GROUPS_FROM;
  const tabs = grouped ? available.filter((x) => x.group === group) : available;
  const open = (t: ReportName) => navigate(`/reports/${t}`, { replace: true });
  const views = REPORT_VIEWS[name];
  const view = views && (viewOf[name] ?? views.options[0].value);
  const showDoctor = WITH_DOCTOR.includes(name) || (name === 'revenue' && by !== 'method' && by !== 'doctor');
  const query: ReportQuery = {
    name,
    from: name === 'plan' ? `${month}-01` : from,
    to: name === 'plan' ? `${month}-01` : to,
    ...(name === 'revenue' && { by }),
    ...(view && { view }),
    ...(showDoctor && { doctorId: doctorId || undefined }),
    ...(name === 'shift' && { shift }),
  };

  return (
    <>
      <PageHeader title="Отчёты" />
      {grouped && (
        <Segmented
          legend="Раздел отчётов"
          hideLegend
          options={REPORT_GROUPS.filter((g) => available.some((x) => x.group === g.value))}
          value={group}
          onChange={(g) => open(available.find((x) => x.group === g)!.name)}
        />
      )}
      <Tabs label="Отчёты" idPrefix="rep" value={name} onChange={open} tabs={tabs.map((x) => ({ value: x.name, label: x.label }))} />
      <TabPanel idPrefix="rep" value={name}>
        <div className={s.panel}>
          <div className={s.toolbar}>
            {WITH_PERIOD.includes(name) && (
              <Period
                from={from}
                to={to}
                onChange={(a, b) => {
                  setFrom(a);
                  setTo(b);
                }}
              />
            )}
            {name === 'plan' && <MonthField month={month} onChange={setMonth} />}
            {name === 'shift' && <ShiftField shift={shift} onChange={setShift} />}
            {showDoctor && <DoctorField value={doctorId} onChange={setDoctorId} />}
            <ReportActions query={query} month={month} />
          </div>
          {name === 'revenue' && <Segmented legend="Разрез" options={BREAKDOWNS} value={by} onChange={setBy} />}
          {views && <Segmented legend={views.legend} options={views.options} value={view!} onChange={(v) => setViewOf({ ...viewOf, [name]: v })} />}
          <ReportBody query={query} />
        </div>
      </TabPanel>
    </>
  );
}

function ReportActions({ query, month }: { query: ReportQuery; month: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const { fileName, file } = await api.exportReport(query);
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      toast.fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={s.toolbarEnd}>
      {query.name === 'plan' && <Button onClick={() => setEditing(true)}>Задать план</Button>}
      <Button onClick={download} disabled={busy}>
        Скачать Excel
      </Button>
      {editing && <PlanModal month={month} onClose={() => setEditing(false)} />}
    </div>
  );
}

function ReportBody({ query }: { query: ReportQuery }) {
  const report = useReport(query);
  if (report.isLoading) return <Loading />;
  if (fatal(report.error) || !report.data) return <ErrorState error={report.error} />;
  const { data } = report;
  return (
    <div className={s.panel} aria-busy={report.isPlaceholderData}>
      <h2 className={r.title}>
        {data.title} <span className={r.period}>{data.period}</span>
      </h2>
      <div className={s.kpis}>
        {data.kpis.map((k) => (
          <Kpi key={k.label} label={k.label} value={formatCell(k.value, k.kind)} tone={k.tone} />
        ))}
      </div>
      {data.warning && <Callout tone="warn">{data.warning}</Callout>}
      {data.sections.map((x) => (
        <ReportTable key={x.title} section={x} />
      ))}
      <details className={r.notes}>
        <summary>Как посчитано</summary>
        <ul>
          {data.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function Period({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const { today } = useSession();
  const prevEnd = addDays(monthStart(today), -1);
  const presets: [string, string, string][] = [
    ['Сегодня', today, today],
    ['Неделя', weekStart(today), today],
    ['Месяц', monthStart(today), today],
    ['Прошлый месяц', monthStart(prevEnd), prevEnd],
  ];
  return (
    <>
      <TextField label="С" type="date" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to < e.target.value ? e.target.value : to)} />
      <TextField label="По" type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && onChange(from > e.target.value ? e.target.value : from, e.target.value)} />
      <div className={s.formActions} role="group" aria-label="Быстрый выбор периода">
        {presets.map(([label, a, b]) => (
          <Button key={label} variant="ghost" aria-pressed={from === a && to === b} onClick={() => onChange(a, b)}>
            {label}
          </Button>
        ))}
      </div>
    </>
  );
}

function MonthField({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  const { today } = useSession();
  // Следующий месяц нужен, чтобы задать план заранее.
  const next = addDays(monthEnd(today), 1);
  const prev = addDays(monthStart(today), -1);
  return (
    <SelectField label="Месяц" value={month} onChange={(e) => onChange(e.target.value)}>
      {[next, today, prev].map((d) => (
        <option key={d} value={d.slice(0, 7)}>
          {formatMonth(d)}
        </option>
      ))}
    </SelectField>
  );
}

function ShiftField({ shift, onChange }: { shift: number | undefined; onChange: (n: number) => void }) {
  const shifts = useCashShifts(true).data ?? [];
  // Администратору доступна одна, текущая смена: выбирать не из чего.
  if (shifts.length < 2) return null;
  return (
    <SelectField label="Смена" value={shift ?? shifts[0].number} onChange={(e) => onChange(Number(e.target.value))}>
      {shifts.map((x) => (
        <option key={x.number} value={x.number}>
          № {x.number}, {formatDate(x.date)}
          {x.open ? ' (открыта)' : ''}
        </option>
      ))}
    </SelectField>
  );
}

function DoctorField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const doctors = useDirectory().data?.employees ?? [];
  return (
    <SelectField label="Врач" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Все врачи</option>
      {doctors.map((d) => (
        <option key={d.id} value={d.id}>
          {d.shortName}
        </option>
      ))}
    </SelectField>
  );
}
