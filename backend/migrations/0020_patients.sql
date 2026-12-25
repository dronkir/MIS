-- Блок А «Пациенты» (ПАЦ-01…07): номер карты, маркеры, жалобы, представитель, документы,
-- анкета здоровья по версиям, данные «со слов пациента» до проверки администратором.

-- =====================================================================
-- Карточка
-- =====================================================================
CREATE SEQUENCE patient_card_no_seq;
ALTER TABLE patient ADD COLUMN card_no integer NOT NULL DEFAULT nextval('patient_card_no_seq');
ALTER SEQUENCE patient_card_no_seq OWNED BY patient.card_no;
ALTER TABLE patient ADD CONSTRAINT patient_card_no_uq UNIQUE (clinic_id, card_no);

-- Факт обращения в клинику — врачебная тайна: пока нет согласия, канала напоминаний нет.
ALTER TABLE patient ALTER COLUMN notify_channel SET DEFAULT 'none';
UPDATE patient SET notify_channel = 'none' WHERE notify_channel <> 'none';

COMMENT ON COLUMN patient.passport IS '{"number": "45 00 000001", "issued": "кем и когда"}';

-- «Ковалев» находит «Ковалёв»: ё и е в поиске и в проверке дублей равны.
DROP INDEX patient_search_trgm;
DROP INDEX patient_dup_idx;
ALTER TABLE patient DROP COLUMN search_text;
ALTER TABLE patient ADD COLUMN search_text text GENERATED ALWAYS AS (
    replace(lower(last_name || ' ' || first_name || ' ' || coalesce(middle_name, '') || ' ' || phone), 'ё', 'е')
) STORED;
CREATE INDEX patient_search_trgm ON patient USING gin (search_text gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX patient_dup_idx ON patient
    (clinic_id, replace(lower(last_name), 'ё', 'е'), replace(lower(first_name), 'ё', 'е'), birth_date) WHERE deleted_at IS NULL;

-- Законный представитель. При смене прежняя строка закрывается: договор мог подписать прежний.
CREATE TABLE patient_guardian (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id  uuid NOT NULL REFERENCES patient(id),
    full_name   text NOT NULL CHECK (btrim(full_name) <> ''),
    document    text NOT NULL,
    created_by  uuid NOT NULL REFERENCES app_user(id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz
);
CREATE UNIQUE INDEX patient_guardian_one ON patient_guardian (patient_id) WHERE deleted_at IS NULL;
CREATE TRIGGER patient_guardian_no_delete BEFORE DELETE ON patient_guardian FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Маркеры. Системные (жалоба, долг, ребёнок…) вычисляются при чтении и здесь не хранятся.
-- =====================================================================
CREATE TABLE marker_type (
    code        text PRIMARY KEY,
    label       text NOT NULL,
    short       text NOT NULL,                 -- подпись в ячейке сетки
    tone        text NOT NULL CHECK (tone IN ('neutral', 'info', 'ok', 'warn', 'danger', 'teal', 'purple')),
    is_system   boolean NOT NULL,
    sort_order  smallint NOT NULL,
    UNIQUE (code, is_system)
);
INSERT INTO marker_type (code, label, short, tone, is_system, sort_order) VALUES
    ('complaint', 'Активная жалоба',                         'Жалоба',      'warn',    true,  1),
    ('medical',   'Медпредупреждение',                       '!',           'danger',  true,  2),
    ('first',     'Первичный пациент',                       'Перв.',       'teal',    true,  3),
    ('debt',      'Есть долг',                               'Долг',        'warn',    true,  4),
    ('child',     'Ребёнок, приходит с представителем',      'Реб.',        'info',    true,  5),
    ('vip',       'VIP',                                     'VIP',         'purple',  false, 6),
    ('staff',     'Сотрудник клиники или родственник',       'Сотр.',       'info',    false, 7),
    ('mobility',  'Маломобильный: нужна помощь, без лестниц', 'Мал.',       'info',    false, 8),
    ('anxious',   'Боится лечения',                          'Страх',       'neutral', false, 9),
    ('no_calls',  'Только сообщения, не звонить',            'Без звонков', 'neutral', false, 10);

CREATE TABLE patient_marker (
    patient_id  uuid NOT NULL REFERENCES patient(id),
    code        text NOT NULL,
    is_system   boolean NOT NULL DEFAULT false CHECK (NOT is_system),  -- системный маркер руками не поставить
    PRIMARY KEY (patient_id, code),
    FOREIGN KEY (code, is_system) REFERENCES marker_type (code, is_system)
);

-- =====================================================================
-- Жалобы со слов пациента. Не дневник врача.
-- =====================================================================
CREATE TABLE patient_complaint (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    text            text NOT NULL CHECK (btrim(text) <> ''),
    appointment_id  uuid REFERENCES appointment(id),       -- закроется вместе с этим приёмом
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    resolved_at     timestamptz,
    resolved_by     uuid REFERENCES app_user(id),
    resolve_reason  text,
    CHECK ((resolved_at IS NULL) = (resolve_reason IS NULL)),
    CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);
CREATE INDEX patient_complaint_patient_idx ON patient_complaint (patient_id, created_at DESC);
CREATE INDEX patient_complaint_active_idx ON patient_complaint (patient_id) WHERE resolved_at IS NULL;
CREATE INDEX patient_complaint_visit_idx ON patient_complaint (appointment_id) WHERE resolved_at IS NULL;
CREATE TRIGGER patient_complaint_no_delete BEFORE DELETE ON patient_complaint FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Документы: одна строка — одно подписание, повторное не затирает прежнее.
-- =====================================================================
ALTER TABLE patient_document
    ALTER COLUMN signed_at TYPE timestamptz USING signed_at::timestamp AT TIME ZONE 'Europe/Moscow',
    ADD COLUMN ids_kind        text CHECK (ids_kind IN ('therapy', 'endo', 'ortho', 'surgery', 'hygiene')),
    -- Отметка сотрудника «скан есть». Сам файл — file_id, появится вместе с загрузкой файлов (ПАЦ-07).
    ADD COLUMN scan_marked_at  timestamptz,
    ADD COLUMN scan_marked_by  uuid REFERENCES app_user(id),
    DROP CONSTRAINT patient_document_kind_check,
    -- Анкета здоровья живёт в health_form.
    ADD CONSTRAINT patient_document_kind_check CHECK (kind IN (
        'pd_consent', 'reminders_consent', 'contract', 'ids', 'plan_signed', 'act', 'scan', 'other')),
    ADD CONSTRAINT patient_document_ids_kind CHECK ((kind = 'ids') = (ids_kind IS NOT NULL));
CREATE TRIGGER patient_document_no_delete BEFORE DELETE ON patient_document FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Анкета здоровья: каждое заполнение — новая версия. Ответы не меняются, врач только подтверждает.
-- =====================================================================
CREATE TABLE health_form (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    version         integer NOT NULL CHECK (version > 0),
    questions_version smallint NOT NULL,       -- редакция списка вопросов, на которые отвечали
    answers         jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
    channel         text NOT NULL CHECK (channel IN ('doctor', 'link', 'kiosk', 'app')),
    filled_by       uuid REFERENCES app_user(id),
    filled_at       timestamptz NOT NULL DEFAULT now(),
    confirmed_by    uuid REFERENCES app_user(id),
    confirmed_at    timestamptz,
    UNIQUE (patient_id, version),
    CHECK ((channel = 'doctor') = (filled_by IS NOT NULL)),
    CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL)),
    CHECK (channel <> 'doctor' OR confirmed_at IS NOT NULL)
);
CREATE FUNCTION health_form_confirm_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.confirmed_at IS NOT NULL
       OR (to_jsonb(NEW) - 'confirmed_at' - 'confirmed_by') <> (to_jsonb(OLD) - 'confirmed_at' - 'confirmed_by') THEN
        RAISE EXCEPTION 'health_form is immutable: save a new version';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER health_form_no_update BEFORE UPDATE ON health_form FOR EACH ROW EXECUTE FUNCTION health_form_confirm_only();
CREATE TRIGGER health_form_no_delete BEFORE DELETE ON health_form FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Что действует сейчас: последняя подтверждённая анкета и более новая, если её врач ещё не проверил.
-- Поэтому «нет» пациента в новой анкете не снимает аллергию, которую врач уже подтвердил.
CREATE VIEW health_form_current AS
    SELECT h.* FROM health_form h
     WHERE h.version = (SELECT max(version) FROM health_form x WHERE x.patient_id = h.patient_id)
        OR h.version = (SELECT max(version) FROM health_form x WHERE x.patient_id = h.patient_id AND x.confirmed_at IS NOT NULL);

-- =====================================================================
-- patient_alert — только предупреждения, внесённые врачом. Предупреждения из анкеты
-- вычисляются из health_form_current, поэтому сохранение анкеты не может затереть слова врача.
-- =====================================================================
ALTER TABLE patient_alert
    ALTER COLUMN alert_type_id DROP NOT NULL,
    ADD COLUMN deleted_by     uuid REFERENCES app_user(id),
    ADD COLUMN delete_reason  text,
    ADD CONSTRAINT patient_alert_has_text CHECK (alert_type_id IS NOT NULL OR btrim(coalesce(note, '')) <> ''),
    ADD CONSTRAINT patient_alert_deleted CHECK ((deleted_at IS NULL) = (delete_reason IS NULL));
CREATE INDEX patient_alert_active_idx ON patient_alert (patient_id) WHERE deleted_at IS NULL;
CREATE TRIGGER patient_alert_no_delete BEFORE DELETE ON patient_alert FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Пациент ввёл сам (киоск, приложение, ссылка). В карточку попадает после проверки администратором.
-- =====================================================================
CREATE TABLE patient_submission (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    channel         text NOT NULL CHECK (channel IN ('link', 'kiosk', 'app')),
    payload         jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload <> '{}'::jsonb),
    status          text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'superseded')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    accepted_fields text[],
    reviewed_by     uuid REFERENCES app_user(id),
    reviewed_at     timestamptz,
    review_note     text,
    CHECK ((status = 'reviewed') = (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL AND accepted_fields IS NOT NULL))
);
-- Пациент отправил ещё раз — проверяется только последнее.
CREATE UNIQUE INDEX patient_submission_one_new ON patient_submission (patient_id) WHERE status = 'new';
CREATE TRIGGER patient_submission_no_delete BEFORE DELETE ON patient_submission FOR EACH ROW EXECUTE FUNCTION forbid_change();
