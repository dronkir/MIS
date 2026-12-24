-- График работы и табель (ГРФ-01…11, РАС-02, РАС-04).
--
-- Месяц живёт в двух состояниях: черновик графика и утверждённый табель. При утверждении текущие
-- строки копируются в слой plan, дальше меняется только слой current, и каждое изменение
-- попадает в roster_correction с причиной.
-- doctor_shift остаётся источником для записи: туда попадают смены врачей только утверждённых месяцев.

CREATE TABLE roster_month (
    clinic_id    uuid NOT NULL REFERENCES clinic(id),
    month        date NOT NULL CHECK (extract(day FROM month) = 1),
    status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
    version      integer NOT NULL DEFAULT 0,      -- утвердить можно только то, что видно на экране
    approved_at  timestamptz,
    approved_by  uuid REFERENCES employee(id),
    PRIMARY KEY (clinic_id, month),
    CHECK ((status = 'approved') = (approved_at IS NOT NULL)),
    CHECK ((status = 'approved') = (approved_by IS NOT NULL))
);

-- ГРФ-06: возврата в черновик нет, иначе правило о причинах можно обойти.
CREATE FUNCTION roster_month_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.clinic_id, NEW.month, NEW.status, NEW.approved_at, NEW.approved_by)
       IS DISTINCT FROM (OLD.clinic_id, OLD.month, OLD.status, OLD.approved_at, OLD.approved_by) THEN
        RAISE EXCEPTION 'approved roster cannot return to draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER roster_month_guard BEFORE UPDATE ON roster_month
    FOR EACH ROW WHEN (OLD.status = 'approved') EXECUTE FUNCTION roster_month_guard();
CREATE TRIGGER roster_month_no_delete BEFORE DELETE ON roster_month FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Одна строка — интервал работы или отсутствие на весь день. Нет строк — выходной.
-- Обед — разрыв между двумя интервалами, в часы он не входит.
CREATE TABLE roster_entry (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    clinic_id    uuid NOT NULL,
    month        date NOT NULL,
    layer        text NOT NULL CHECK (layer IN ('current', 'plan')),
    employee_id  uuid NOT NULL REFERENCES employee(id),
    date         date NOT NULL,
    kind         text NOT NULL CHECK (kind IN ('work', 'vacation', 'sick', 'unpaid', 'no_show')),
    position     text CHECK (position IN ('admin', 'operator', 'doctor', 'assistant', 'manager', 'other')),  -- должность на день смены
    from_min     smallint,                         -- минуты от полуночи по времени клиники
    to_min       smallint,
    room_id      uuid REFERENCES room(id),
    FOREIGN KEY (clinic_id, month) REFERENCES roster_month (clinic_id, month),
    CHECK (month = date - (extract(day FROM date)::int - 1)),
    CONSTRAINT roster_entry_work CHECK (CASE WHEN kind = 'work'
        THEN position IS NOT NULL AND from_min IS NOT NULL AND to_min IS NOT NULL
             AND from_min >= 0 AND from_min < to_min AND to_min <= 1440
        ELSE num_nonnulls(position, from_min, to_min, room_id) = 0 END),
    CONSTRAINT roster_entry_room CHECK (CASE position
        WHEN 'doctor' THEN room_id IS NOT NULL
        WHEN 'assistant' THEN true
        ELSE room_id IS NULL END),
    -- Интервалы одного дня не пересекаются, отсутствие занимает день целиком.
    CONSTRAINT roster_entry_employee_no_overlap EXCLUDE USING gist (
        layer WITH =, employee_id WITH =, date WITH =,
        int4range(coalesce(from_min, 0), coalesce(to_min, 1440)) WITH &&),
    -- РАС-04: в одном кабинете в одно время один врач, в том числе в черновике.
    CONSTRAINT roster_entry_room_no_overlap EXCLUDE USING gist (
        layer WITH =, room_id WITH =, date WITH =, int4range(from_min, to_min) WITH &&) WHERE (position = 'doctor')
);
CREATE INDEX roster_entry_month_idx ON roster_entry (clinic_id, month, layer);

-- ГРФ-02: план появляется при утверждении и больше не меняется.
CREATE FUNCTION roster_plan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        IF OLD.layer = 'plan' THEN
            RAISE EXCEPTION 'roster plan is immutable' USING ERRCODE = 'check_violation';
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    END IF;
    IF NEW.layer = 'plan' AND EXISTS (SELECT 1 FROM roster_month m
        WHERE m.clinic_id = NEW.clinic_id AND m.month = NEW.month AND m.status = 'approved') THEN
        RAISE EXCEPTION 'roster plan is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER roster_plan_guard BEFORE INSERT OR UPDATE OR DELETE ON roster_entry
    FOR EACH ROW EXECUTE FUNCTION roster_plan_guard();

-- ГРФ-03: что было, что стало, почему, кто и когда. before/after — ячейка дня, NULL — выходной.
CREATE TABLE roster_correction (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    clinic_id    uuid NOT NULL,
    month        date NOT NULL,
    employee_id  uuid NOT NULL REFERENCES employee(id),
    date         date NOT NULL,
    before       jsonb,
    after        jsonb,
    reason       text NOT NULL CHECK (btrim(reason) <> ''),
    comment      text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    created_by   uuid NOT NULL REFERENCES employee(id),
    FOREIGN KEY (clinic_id, month) REFERENCES roster_month (clinic_id, month),
    CHECK (before IS DISTINCT FROM after),
    CHECK (reason <> 'Другое' OR btrim(coalesce(comment, '')) <> '')
);
CREATE INDEX roster_correction_month_idx ON roster_correction (clinic_id, month, id DESC);
CREATE TRIGGER roster_correction_no_change BEFORE UPDATE OR DELETE ON roster_correction
    FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Без кабинета врачу нельзя поставить смену. Экрана кабинетов пока нет, поэтому у клиники без них
-- появляются два, как в демо. Новой клинике их создаёт команда manager create.
INSERT INTO room (clinic_id, code, name, sort_order)
SELECT c.id, n::text, 'Кабинет ' || n, n
  FROM clinic c CROSS JOIN generate_series(1, 2) AS n
 WHERE NOT EXISTS (SELECT 1 FROM room r WHERE r.clinic_id = c.id);
