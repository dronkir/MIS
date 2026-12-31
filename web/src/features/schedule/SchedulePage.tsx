import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useSession } from "../../app/session";
import { fatal } from "../../data/connection";
import type { AppointmentView, DayGrid } from "../../data/contract";
import { useDay, useDirectory, useLoad, useRange } from "../../data/queries";
import {
  holdsSlot,
  STATUS_LABEL,
  STATUS_ORDER,
} from "../../domain/appointment";
import {
  addDays,
  clinicIso,
  clinicParts,
  durationMin,
  formatDay,
  formatDuration,
  formatMonth,
  hhmm,
  monthEnd,
  monthStart,
  weekdayMon0,
  weekStart,
  formatDayMonth,
} from "../../domain/time";
import { visitsOutsideShift } from "../../domain/schedule";
import type { Employee, Room, Shift } from "../../domain/types";
import {
  Button,
  Callout,
  controlClass,
  DoctorName,
  ErrorState,
  experienceText,
  LinkButton,
  Loading,
  Segmented,
} from "../../ui";
import { ToPayQueue } from "../shared/ToPayQueue";
import { ActionList } from "./ActionList";
import { ScheduleGrid, type GridColumn, type GridGroup } from "./ScheduleGrid";
import { VisitAside } from "./VisitAside";
import s from "./schedule.module.css";

const LEGEND = [
  ...STATUS_ORDER.map((k) => ({ key: k, name: STATUS_LABEL[k] })),
  { key: "unpaid", name: "Завершён, ждёт оплаты" },
];

type View = "day" | "week" | "month";
type Group = "room" | "doctor";

const hh = (iso: string) => clinicParts(iso).hh;
const byStart = (a: { start: string }, b: { start: string }) =>
  a.start.localeCompare(b.start);

const MIN_GRID_PX = 420;
/** Нижний отступ страницы из AppShell. */
const PAGE_BOTTOM_PX = 40;

/** Сколько места осталось от блока до низа окна: по нему сетка и панель визита прокручиваются сами, а страница стоит. */
function useFitHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [px, setPx] = useState<number>();
  // Без списка зависимостей: над сеткой что-то появилось или исчезло, и место изменилось.
  useLayoutEffect(() => {
    const measure = () => {
      if (!ref.current) return;
      const top = ref.current.getBoundingClientRect().top + window.scrollY;
      setPx(Math.max(MIN_GRID_PX, Math.floor(window.innerHeight - top - PAGE_BOTTOM_PX)));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });
  return { ref, style: { "--fit": px ? `${px}px` : undefined } as CSSProperties };
}

export function SchedulePage() {
  const fit = useFitHeight();
  const { today, now, can, user } = useSession();
  /** Врач и ассистент: журнал записи только для чтения, по умолчанию свои колонки. */
  const readOnly = !can("appointment.create");
  const ownDoctorId = readOnly ? (user.doctorId ?? "") : "";
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const date = params.get("date") ?? today;
  const view = (params.get("view") as View | null) ?? "day";
  const group =
    (params.get("group") as Group | null) ?? (ownDoctorId ? "doctor" : "room");
  const specialty = params.get("spec") ?? "";
  // «all» — явный выбор «Все врачи», когда по умолчанию стоит свой врач.
  const rawDoctor = params.get("doctor") ?? ownDoctorId;
  const doctorParam = rawDoctor === "all" ? "" : rawDoctor;
  const [selectedId, setSelectedId] = useState<string | undefined>(
    params.get("visit") ?? undefined,
  );
  const [q, setQ] = useState("");

  const dir = useDirectory();
  const employees = dir.data?.employees ?? [];
  const working = employees.filter((e) => !e.dismissed);
  const specialties = [...new Set(working.map((e) => e.specialty))];
  const doctorsInSpec = working.filter(
    (e) => !specialty || e.specialty === specialty,
  );
  const doctorId = doctorParam;
  // Неделя по всем: колонка = кабинет в дне, а не врач. 4 врача × 6 дней на 1366 px не помещаются (НФ-01),
  // а 2 кабинета × 6 дней помещаются, и визиты в одном кабинете не пересекаются.
  const weekAll = view === "week" && !doctorId;

  const wFrom = weekStart(date);
  const wTo = addDays(wFrom, 6);
  const mFrom = monthStart(date);
  const mTo = monthEnd(date);
  const day = useDay(date);
  const week = useRange(wFrom, wTo, view === "week");
  const month = useLoad(
    mFrom,
    mTo,
    { doctorId: doctorId || undefined, specialty: specialty || undefined },
    view === "month",
  );

  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const doctorOk = (id: string) =>
    (!doctorId || id === doctorId) &&
    (!specialty || employees.find((e) => e.id === id)?.specialty === specialty);

  const kpi = useMemo(() => {
    if (!day.data || !dir.data) return [];
    if (readOnly) {
      // Врачу загрузка кабинетов клиники ни к чему: считаем по выбранному врачу (по умолчанию — по себе).
      const mine = (id: string) => !doctorId || id === doctorId;
      const shiftMin = day.data.shifts
        .filter((x) => mine(x.doctorId))
        .reduce((n, x) => n + durationMin(x.start, x.end), 0);
      const active = day.data.appointments.filter(
        (a) => mine(a.doctorId) && holdsSlot(a),
      );
      const busy = active.reduce((n, a) => n + durationMin(a.start, a.end), 0);
      const came = active.filter((a) =>
        ["arrived", "in_chair", "completed"].includes(a.status),
      ).length;
      return [
        { label: "Визитов за день", value: `${active.length} · пришли ${came}` },
        { label: "Свободно в сменах", value: formatDuration(Math.max(0, shiftMin - busy)) },
      ];
    }
    const byRoom = dir.data.rooms.map((r) => {
      const shiftMin = day.data.shifts
        .filter((x) => x.roomId === r.id)
        .reduce((n, x) => n + durationMin(x.start, x.end), 0);
      const busy = day.data.appointments
        .filter((a) => a.roomId === r.id && holdsSlot(a))
        .reduce((n, a) => n + durationMin(a.start, a.end), 0);
      return {
        label: `${r.name}, загрузка`,
        value: shiftMin ? `${Math.round((busy / shiftMin) * 100)}%` : "—",
        free: shiftMin - busy,
      };
    });
    const active = day.data.appointments.filter(holdsSlot);
    const came = active.filter((a) =>
      ["arrived", "in_chair", "completed"].includes(a.status),
    ).length;
    const free = byRoom.reduce((n, r) => n + Math.max(0, r.free), 0);
    return [
      ...byRoom,
      { label: "Визитов за день", value: `${active.length} · пришли ${came}` },
      { label: "Свободно в сменах", value: formatDuration(free) },
    ];
  }, [day.data, dir.data, readOnly, doctorId]);

  if (dir.isLoading || day.isLoading)
    return <Loading what="Загружаю расписание" />;
  if (fatal(dir.error) || fatal(day.error) || !dir.data || !day.data)
    return <ErrorState error={dir.error ?? day.error} />;

  const rooms = dir.data.rooms;
  const markers = dir.data.markers;
  const stranded = visitsOutsideShift(day.data.appointments, day.data.shifts, now);
  const doctor = (id: string) => employees.find((e) => e.id === id);
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? "";
  const book = (roomId: string, d: string, minute: number) => {
    if (can("appointment.create"))
      navigate(
        `/booking?room=${roomId}&start=${encodeURIComponent(clinicIso(d, minute))}`,
      );
  };
  /** Клик в колонке врача: записываем в кабинет его смены на эту минуту. */
  const bookDoctor =
    (shiftsOfDoctor: Shift[], d: string) => (minute: number) => {
      const at = clinicIso(d, minute);
      const sh = shiftsOfDoctor.find((x) => x.start <= at && at < x.end);
      if (sh) book(sh.roomId, d, minute);
    };

  const pool: AppointmentView[] =
    view === "week"
      ? (week.data ?? []).flatMap((g) => g.appointments)
      : day.data.appointments;
  const selected = pool.find((a) => a.id === selectedId);

  const step = (dir: -1 | 1) => {
    if (view === "day") return addDays(date, dir);
    if (view === "week") return addDays(date, 7 * dir);
    return dir < 0 ? monthStart(addDays(mFrom, -1)) : addDays(mTo, 1);
  };
  const isCurrent =
    view === "day"
      ? date === today
      : view === "week"
        ? weekStart(today) === wFrom
        : monthStart(today) === mFrom;
  const periodLabel =
    view === "day"
      ? formatDay(date)
      : view === "week"
        ? `${formatDayMonth(wFrom)} – ${formatDayMonth(wTo)}`
        : formatMonth(date);

  const select = (id: string) => {
    setSelectedId(id);
    setParam({ visit: id });
  };
  const closeVisit = () => {
    setSelectedId(undefined);
    setParam({ visit: "" });
  };

  // Дни, когда клиника закрыта (ни смен, ни визитов), не занимают место на 1366 px.
  const weekDays = (week.data ?? []).filter(
    (g) => g.shifts.length > 0 || g.appointments.length > 0,
  );
  const noShifts = (period: string) =>
    `${period} смен нет ни у одного врача: клиника закрыта или график ещё не утверждён.`;
  const all = weekAll
    ? weekRoomColumns(weekDays, rooms, doctor, doctorOk, today, now, bookDoctor, readOnly, (d) =>
        setParam({ date: d, view: "" }),
      )
    : undefined;

  return (
    <>
      <div className={s.toolbar}>
        <h1>{readOnly ? "Журнал записи" : "Расписание"}</h1>
        <div className={s.dayNav} role="group" aria-label="Выбор периода">
          <Button
            className={s.iconBtn}
            aria-label="Назад"
            onClick={() => setParam({ date: step(-1) })}
          >
            ‹
          </Button>
          <label>
            <span className="visually-hidden">Дата</span>
            <input
              type="date"
              className={controlClass}
              value={date}
              onChange={(e) =>
                e.target.value && setParam({ date: e.target.value })
              }
            />
          </label>
          <Button
            className={s.iconBtn}
            aria-label="Вперёд"
            onClick={() => setParam({ date: step(1) })}
          >
            ›
          </Button>
          {!isCurrent && (
            <Button variant="ghost" onClick={() => setParam({ date: "" })}>
              Сегодня
            </Button>
          )}
        </div>
        <span aria-live="polite">{periodLabel}</span>
        <form
          className={s.search}
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(`/patients?q=${encodeURIComponent(q)}`);
          }}
        >
          <input
            className={controlClass}
            aria-label="Поиск пациента"
            placeholder="Поиск: ФИО или телефон"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {can("appointment.create") && (
            <LinkButton to={`/booking?date=${date}`} variant="primary">
              + Записать
            </LinkButton>
          )}
        </form>
      </div>

      {view === "day" && !readOnly && stranded.length > 0 && (
        <Callout tone="danger" title="Пациенты записаны, а врача нет в смене">
          <ul className={s.stranded}>
            {stranded.map((a) => (
              <li key={a.id}>
                <Button variant="ghost" onClick={() => select(a.id)}>
                  {hhmm(a.start)} {a.patientShortName}
                </Button>{" "}
                врач {doctor(a.doctorId)?.shortName}
              </li>
            ))}
          </ul>
          Позвоните пациентам и перенесите или отмените визиты.
        </Callout>
      )}

      <div className={s.viewSwitch}>
        <Segmented
          legend="Период"
          hideLegend
          value={view}
          onChange={(v) => setParam({ view: v === "day" ? "" : v })}
          options={[
            { value: "day", label: "День" },
            { value: "week", label: "Неделя" },
            { value: "month", label: "Месяц" },
          ]}
        />
        {view === "day" && (
          <Segmented
            legend="Колонки"
            hideLegend
            value={group}
            onChange={(v) =>
              setParam({ group: v === (ownDoctorId ? "doctor" : "room") ? "" : v })
            }
            options={[
              { value: "room", label: "По кабинетам" },
              { value: "doctor", label: "По врачам" },
            ]}
          />
        )}
        <label className={s.doctorFilter}>
          Специализация
          <select
            value={specialty}
            onChange={(e) => {
              const spec = e.target.value;
              const keep =
                !spec ||
                employees.find((x) => x.id === doctorParam)?.specialty === spec;
              setParam({
                spec,
                doctor: keep ? (params.get("doctor") ?? "") : ownDoctorId ? "all" : "",
              });
            }}
          >
            <option value="">Все</option>
            {specialties.map((sp) => (
              <option key={sp} value={sp}>
                {sp}
              </option>
            ))}
          </select>
        </label>
        <label className={s.doctorFilter}>
          Врач
          <select
            value={doctorId || "all"}
            onChange={(e) => {
              const v = e.target.value;
              // Значение по умолчанию не пишем в адрес: свой врач у врача, «Все» у администратора.
              const isDefault = ownDoctorId ? v === ownDoctorId : v === "all";
              setParam({ doctor: isDefault ? "" : v });
            }}
          >
            <option value="all">
              {specialty ? `Все: ${specialty}` : "Все врачи"}
            </option>
            {doctorsInSpec.map((e) => (
              <option key={e.id} value={e.id}>
                {e.shortName}, {e.specialty}
                {e.id === ownDoctorId ? " (я)" : ""}
              </option>
            ))}
          </select>
        </label>
        {readOnly && (
          <span className={s.rules}>
            Только просмотр. Записать, подтвердить, перенести или отменить визит может
            администратор или оператор КЦ.
          </span>
        )}
      </div>

      {view === "day" && (
        <div className={s.summary}>
          {can("payment.create") && date === today && <ToPayQueue compact />}
          <dl className={s.kpis}>
            {kpi.map((k) => (
              <div key={k.label}>
                <dt>{k.label}:</dt>
                <dd>{k.value}</dd>
              </div>
            ))}
          </dl>
          <Legend />
        </div>
      )}

      {view === "month" ? (
        month.isLoading || !month.data ? (
          <Loading what="Считаю загрузку месяца" />
        ) : (
          <MonthView
            from={mFrom}
            data={month.data}
            today={today}
            onOpen={(d) => setParam({ date: d, view: "" })}
            scope={
              doctorId
                ? `врач ${doctor(doctorId)?.shortName}`
                : specialty
                  ? `специализация: ${specialty}`
                  : "вся клиника"
            }
          />
        )
      ) : (
        <div
          ref={fit.ref}
          style={fit.style}
          className={`${s.layout} ${weekAll && !selected ? s.layoutWide : ""}`}
        >
          {view === "day" ? (
            <ScheduleGrid
              label={
                group === "room"
                  ? "Расписание дня по кабинетам"
                  : "Расписание дня по врачам"
              }
              columns={
                group === "room"
                  ? roomColumns(
                      day.data,
                      rooms,
                      doctor,
                      doctorOk,
                      today,
                      date === today ? now : undefined,
                      book,
                      readOnly,
                    )
                  : doctorColumns(
                      day.data,
                      employees,
                      roomName,
                      doctorOk,
                      today,
                      date === today ? now : undefined,
                      bookDoctor,
                      readOnly,
                    )
              }
              emptyText={
                day.data.shifts.length === 0 ? noShifts("В этот день") : undefined
              }
              markers={markers}
              selectedId={selectedId}
              onSelect={select}
            />
          ) : week.error && !week.data ? (
            <ErrorState error={week.error} />
          ) : week.isLoading || !week.data ? (
            <Loading what="Загружаю неделю" />
          ) : all ? (
            <ScheduleGrid
              label={specialty ? `Неделя, специализация: ${specialty}` : "Неделя по всем врачам"}
              columns={all.columns}
              groups={all.groups}
              emptyText={
                weekDays.length === 0 ? noShifts("На этой неделе") : undefined
              }
              markers={markers}
              selectedId={selectedId}
              onSelect={select}
            />
          ) : (
            <ScheduleGrid
              dense
              label={`Неделя врача ${doctor(doctorId)?.shortName ?? ""}`}
              emptyText={noShifts("На этой неделе")}
              columns={weekDays.map((g) => {
                const sh = g.shifts
                  .filter((x) => x.doctorId === doctorId)
                  .sort(byStart);
                return {
                  key: g.date,
                  title: formatDay(g.date),
                  meta: sh.length
                    ? sh
                        .map(
                          (x) =>
                            `${hh(x.start)}–${hh(x.end)} ${roomName(x.roomId)}`,
                        )
                        .join(" · ")
                    : "Нет смен",
                  appointments: g.appointments.filter(
                    (a) => a.doctorId === doctorId,
                  ),
                  bands: sh.map((x) => ({
                    start: x.start,
                    end: x.end,
                    label: roomName(x.roomId),
                  })),
                  blocks: [],
                  highlight: g.date === today,
                  nowIso: g.date === today ? now : undefined,
                  onEmpty:
                    sh.length && !readOnly
                      ? bookDoctor(sh, g.date)
                      : undefined,
                };
              })}
              markers={markers}
              selectedId={selectedId}
              onSelect={select}
            />
          )}
          {(!weekAll || selected) && (
          <aside className={s.aside} aria-label="Панель визита">
            {weekAll && (
              <Button variant="ghost" onClick={closeVisit}>
                Закрыть панель
              </Button>
            )}
            {view === "week" && doctorId && (
              <WeekDoctorCard doctor={doctor(doctorId)} today={today} />
            )}
            {selected ? (
              <VisitAside
                key={selected.id}
                appt={selected}
                roomName={roomName(selected.roomId)}
                doctor={doctor(selected.doctorId)}
              />
            ) : (
              <p className={s.rules}>
                {readOnly
                  ? "Выберите визит в сетке, чтобы увидеть детали."
                  : "Выберите визит в сетке, чтобы увидеть детали. Клик по пустому месту в сетке открывает новую запись на это время."}
              </p>
            )}
            {view === "day" && !readOnly && (
              <ActionList
                appointments={day.data.appointments}
                roomName={roomName}
              />
            )}
          </aside>
          )}
        </div>
      )}
    </>
  );
}

function Legend() {
  return (
    <details className={s.legendFold}>
      <summary>Обозначения</summary>
      <ul className={s.legend} aria-label="Обозначения статусов">
        {LEGEND.map((l) => (
          <li key={l.key}>
            <span className={`${s.swatch} ${s[`st_${l.key}`]}`} />
            {l.name}
          </li>
        ))}
      </ul>
    </details>
  );
}

function ShiftDoctor({
  shift,
  doctor,
  today,
}: {
  shift: Shift;
  doctor?: Employee;
  today: string;
}) {
  return (
    <span>
      {hh(shift.start)}–{hh(shift.end)}{" "}
      <DoctorName doctor={doctor} today={today} /> {doctor?.specialty}
    </span>
  );
}

function roomColumns(
  g: DayGrid,
  rooms: Room[],
  doctor: (id: string) => Employee | undefined,
  doctorOk: (id: string) => boolean,
  today: string,
  nowIso: string | undefined,
  book: (roomId: string, d: string, minute: number) => void,
  readOnly: boolean,
): GridColumn[] {
  return rooms.map((r) => {
    const sh = g.shifts.filter((x) => x.roomId === r.id).sort(byStart);
    return {
      key: r.id,
      title: r.name,
      meta: sh.length ? (
        <span className={s.headDoctors}>
          {sh.map((x) => (
            <ShiftDoctor
              key={x.start}
              shift={x}
              doctor={doctor(x.doctorId)}
              today={today}
            />
          ))}
        </span>
      ) : (
        "Нет смен"
      ),
      appointments: g.appointments.filter(
        (a) => a.roomId === r.id && doctorOk(a.doctorId),
      ),
      bands: sh
        .filter((x) => doctorOk(x.doctorId))
        .map((x) => ({
          start: x.start,
          end: x.end,
          label: `${doctor(x.doctorId)?.shortName ?? ""} · ${doctor(x.doctorId)?.specialty ?? ""}`,
        })),
      blocks: g.blocks.filter((b) => b.roomId === r.id),
      nowIso,
      onEmpty: readOnly
        ? undefined
        : (minute: number) => book(r.id, g.date, minute),
    };
  });
}

function doctorColumns(
  g: DayGrid,
  employees: Employee[],
  roomName: (id: string) => string,
  doctorOk: (id: string) => boolean,
  today: string,
  nowIso: string | undefined,
  bookDoctor: (sh: Shift[], d: string) => (minute: number) => void,
  readOnly: boolean,
): GridColumn[] {
  return employees
    .filter((e) => doctorOk(e.id) && g.shifts.some((x) => x.doctorId === e.id))
    .map((e) => {
      const sh = g.shifts.filter((x) => x.doctorId === e.id).sort(byStart);
      return {
        key: e.id,
        title: <DoctorName doctor={e} today={today} />,
        meta: `${e.specialty}, ${experienceText(e.practiceSince, today)} · ${sh.map((x) => `${hh(x.start)}–${hh(x.end)} ${roomName(x.roomId)}`).join(" · ")}`,
        appointments: g.appointments.filter((a) => a.doctorId === e.id),
        bands: sh.map((x) => ({
          start: x.start,
          end: x.end,
          label: roomName(x.roomId),
        })),
        blocks: [],
        nowIso,
        onEmpty: readOnly ? undefined : bookDoctor(sh, g.date),
      };
    });
}

/** «Орлова Т. А.» → «Орлова»: в узкой колонке инициалы не помещаются. */
const surname = (e?: Employee) => e?.shortName.split(" ")[0] ?? "";

/** Неделя по всем врачам: день → колонки кабинетов. Кабинет без подходящих под фильтр смен и визитов не показываем. */
function weekRoomColumns(
  days: DayGrid[],
  rooms: Room[],
  doctor: (id: string) => Employee | undefined,
  doctorOk: (id: string) => boolean,
  today: string,
  now: string,
  bookDoctor: (sh: Shift[], d: string) => (minute: number) => void,
  readOnly: boolean,
  openDay: (date: string) => void,
): { columns: GridColumn[]; groups: GridGroup[] } {
  const used = rooms.filter((r) =>
    days.some((g) =>
      [...g.shifts, ...g.appointments].some(
        (x) => x.roomId === r.id && doctorOk(x.doctorId),
      ),
    ),
  );
  if (used.length === 0) return { columns: [], groups: [] };
  return {
    groups: days.map((g) => ({
      key: g.date,
      span: used.length,
      highlight: g.date === today,
      title: (
        <button
          type="button"
          className={s.dayLink}
          title="Открыть день"
          onClick={() => openDay(g.date)}
        >
          {/* «Ср, 10 февраля» → «Ср, 10 фев» */}
          {formatDay(g.date).replace(/(\s\S{3})\S*$/, "$1")}
        </button>
      ),
    })),
    columns: days.flatMap((g) =>
      used.map((r, i) => {
        const sh = g.shifts
          .filter((x) => x.roomId === r.id && doctorOk(x.doctorId))
          .sort(byStart);
        return {
          key: `${formatDay(g.date)}, ${r.name}`,
          title: r.name.replace("Кабинет", "Каб."),
          meta: sh.length
            ? sh.map((x) => (
                <div key={x.start} title={doctor(x.doctorId)?.shortName}>
                  <div className={s.laneDoctor}>{surname(doctor(x.doctorId))}</div>
                  {hh(x.start)}–{hh(x.end)}
                </div>
              ))
            : "Нет смен",
          appointments: g.appointments.filter(
            (a) => a.roomId === r.id && doctorOk(a.doctorId),
          ),
          bands: sh.map((x) => ({
            start: x.start,
            end: x.end,
            label: surname(doctor(x.doctorId)),
          })),
          blocks: g.blocks.filter((b) => b.roomId === r.id),
          groupStart: i === 0,
          highlight: g.date === today,
          nowIso: g.date === today ? now : undefined,
          onEmpty:
            sh.length && !readOnly ? bookDoctor(sh, g.date) : undefined,
        };
      }),
    ),
  };
}

function WeekDoctorCard({
  doctor,
  today,
}: {
  doctor?: Employee;
  today: string;
}) {
  if (!doctor) return null;
  return (
    <div className={s.inline}>
      <DoctorName doctor={doctor} today={today} />
      <span className={s.visitMeta}>
        {doctor.specialty}, {experienceText(doctor.practiceSince, today)}
        {doctor.accreditationYear ? `, аккредитация ${doctor.accreditationYear} г.` : ""}
      </span>
      {doctor.bio && <span className={s.rules}>{doctor.bio}</span>}
    </div>
  );
}

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function MonthView({
  from,
  data,
  today,
  onOpen,
  scope,
}: {
  from: string;
  data: { date: string; shiftMin: number; busyMin: number; visits: number }[];
  today: string;
  onOpen: (date: string) => void;
  scope: string;
}) {
  const pad = weekdayMon0(from);
  return (
    <section aria-label={`Загрузка за месяц, ${scope}`}>
      <p className={s.rules}>
        Месяц показывает загрузку, а не визиты ({scope}). Нажмите на день, чтобы
        открыть его расписание.
      </p>
      <div className={s.month}>
        {WEEKDAYS.map((w) => (
          <div key={w} className={s.monthHead} aria-hidden="true">
            {w}
          </div>
        ))}
        {Array.from({ length: pad }, (_, i) => (
          <div key={`pad-${i}`} className={s.monthOut} />
        ))}
        {data.map((d) => {
          const pct = d.shiftMin
            ? Math.min(100, Math.round((d.busyMin / d.shiftMin) * 100))
            : 0;
          const free = Math.max(0, d.shiftMin - d.busyMin);
          const n = Number(d.date.slice(8));
          return (
            <button
              key={d.date}
              type="button"
              className={`${s.monthCell} ${d.date === today ? s.monthToday : ""}`}
              disabled={d.shiftMin === 0}
              onClick={() => onOpen(d.date)}
              aria-label={
                d.shiftMin
                  ? `${formatDay(d.date)}: визитов ${d.visits}, загрузка ${pct}%, свободно ${formatDuration(free)}`
                  : `${formatDay(d.date)}: смен нет`
              }
            >
              <span className={s.monthDay}>{n}</span>
              {d.shiftMin > 0 ? (
                <>
                  <span
                    className={`${s.monthBar} ${pct >= 85 ? s.monthBarHigh : ""}`}
                    aria-hidden="true"
                  >
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  <span className={s.monthMeta}>
                    {d.visits} виз. · {pct}%
                  </span>
                  <span className={s.monthMeta}>
                    свободно {formatDuration(free)}
                  </span>
                </>
              ) : (
                <span className={s.monthMeta}>нет смен</span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
