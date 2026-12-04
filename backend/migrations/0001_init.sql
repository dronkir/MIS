-- МиниМис: начальная схема БД (этап 1, ядро)
-- Источник истины для структуры данных. Типы для TypeScript генерируются из БД (kysely-codegen).
-- Принципы (см. docs/architecture.md, раздел 5):
--   * все ключи uuid, все время timestamptz (UTC), часовой пояс клиники хранится в clinic.timezone;
--   * деньги — целые копейки (bigint), никаких float/numeric в расчётах;
--   * удаление только логическое (deleted_at), медданные не удаляются физически (НФ-12);
--   * clinic_id во всех бизнес-таблицах — задел на второй филиал;
--   * пересечения записей запрещены на уровне БД (exclusion constraints, РАС-04).

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- =====================================================================
-- Организация
-- =====================================================================
CREATE TABLE clinic (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name            text NOT NULL,
    legal_name      text NOT NULL,
    inn             text NOT NULL,
    kpp             text,
    ogrn            text,
    license_number  text,
    address         text NOT NULL,
    phone           text,
    timezone        text NOT NULL DEFAULT 'Europe/Moscow',
    work_day_start  time NOT NULL DEFAULT '09:00',
    work_day_end    time NOT NULL DEFAULT '22:00',
    slot_minutes    smallint NOT NULL DEFAULT 15 CHECK (slot_minutes IN (5, 10, 15, 20, 30)),
    frmo_oid        text,                      -- задел ЕГИСЗ (ФРМО)
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE room (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    code        text NOT NULL,
    name        text NOT NULL,
    is_active   boolean NOT NULL DEFAULT true,
    sort_order  smallint NOT NULL DEFAULT 0,
    UNIQUE (clinic_id, code)
);

-- =====================================================================
-- Пользователи, роли, права (раздел 2 ТЗ, АДМ-01)
-- Права — гранулярные строки ('appointment.write', 'medical.read' ...),
-- роли собираются из прав в интерфейсе без доработки кода.
-- =====================================================================
CREATE TABLE specialty (
    id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code    text NOT NULL UNIQUE,
    name    text NOT NULL
);

CREATE TABLE employee (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    last_name       text NOT NULL,
    first_name      text NOT NULL,
    middle_name     text,
    snils           text,
    phone           text,
    email           text,
    specialty_id    uuid REFERENCES specialty(id),
    is_doctor       boolean NOT NULL DEFAULT false,
    color           text,                      -- цвет врача в сетке
    frmr_id         text,                      -- задел ЕГИСЗ (ФРМР)
    hired_at        date,
    fired_at        date,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz
);

CREATE TABLE app_user (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id         uuid NOT NULL UNIQUE REFERENCES employee(id),
    login               text NOT NULL,
    password_hash       text NOT NULL,          -- argon2id
    must_change_password boolean NOT NULL DEFAULT true,
    is_blocked          boolean NOT NULL DEFAULT false,  -- уволенный блокируется, история остаётся
    failed_logins       smallint NOT NULL DEFAULT 0,
    last_login_at       timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_login_uq ON app_user (lower(login));

CREATE TABLE role (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,          -- admin, doctor, assistant, manager, sysadmin
    name        text NOT NULL,
    is_system   boolean NOT NULL DEFAULT false
);

CREATE TABLE role_permission (
    role_id     uuid NOT NULL REFERENCES role(id) ON DELETE CASCADE,
    permission  text NOT NULL,
    PRIMARY KEY (role_id, permission)
);

CREATE TABLE user_role (
    user_id     uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
    role_id     uuid NOT NULL REFERENCES role(id),
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE user_session (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         uuid NOT NULL REFERENCES app_user(id),
    token_hash      bytea NOT NULL UNIQUE,     -- в cookie лежит токен, в БД только хэш
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_seen_at    timestamptz NOT NULL DEFAULT now(),   -- автовыход через 15 минут (НФ-06)
    ip              inet,
    user_agent      text,
    revoked_at      timestamptz
);

-- =====================================================================
-- График врачей (РАС-02)
-- =====================================================================
CREATE TABLE shift_template (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    name        text NOT NULL,
    start_time  time NOT NULL,
    end_time    time NOT NULL,
    CHECK (end_time > start_time)
);

CREATE TABLE doctor_shift (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    employee_id uuid NOT NULL REFERENCES employee(id),
    room_id     uuid NOT NULL REFERENCES room(id),
    period      tstzrange NOT NULL,
    kind        text NOT NULL DEFAULT 'work' CHECK (kind IN ('work')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    CHECK (NOT isempty(period)),
    -- врач не может работать в двух сменах одновременно, кабинет не отдаётся двум врачам
    EXCLUDE USING gist (employee_id WITH =, period WITH &&) WHERE (deleted_at IS NULL),
    EXCLUDE USING gist (room_id WITH =, period WITH &&) WHERE (deleted_at IS NULL)
);

CREATE TABLE employee_absence (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    kind        text NOT NULL CHECK (kind IN ('vacation', 'sick_leave', 'other')),
    period      daterange NOT NULL,
    comment     text,
    deleted_at  timestamptz
);

-- =====================================================================
-- Пациенты (ПАЦ)
-- =====================================================================
CREATE TABLE lead_source (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,          -- call, messenger, site, walk_in, kiosk, mobile
    name        text NOT NULL,
    is_active   boolean NOT NULL DEFAULT true
);

CREATE TABLE patient (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    last_name       text NOT NULL,
    first_name      text NOT NULL,
    middle_name     text,
    birth_date      date NOT NULL,
    sex             char(1) CHECK (sex IN ('M', 'F')),
    phone           text NOT NULL,             -- E.164: +79991234567
    email           text,
    address         text,
    passport        jsonb,                     -- {series, number, issued_by, issued_at, code}
    snils           text,
    inn             text,
    source_id       uuid REFERENCES lead_source(id),
    comment         text,
    -- уведомления (НПМ-02, НПМ-06)
    notify_channel  text NOT NULL DEFAULT 'sms' CHECK (notify_channel IN ('sms', 'telegram', 'none')),
    telegram_chat_id bigint,
    notify_opt_out_at timestamptz,
    -- задел: аккаунт в мобильном приложении (этап 3)
    app_account_id  uuid,
    search_text     text GENERATED ALWAYS AS (
                        lower(last_name || ' ' || first_name || ' ' || coalesce(middle_name, '') || ' ' || phone)
                    ) STORED,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz
);
-- ПАЦ-02: поиск по части ФИО и телефона < 1 с
CREATE INDEX patient_search_trgm ON patient USING gin (search_text gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX patient_phone_idx ON patient (phone) WHERE deleted_at IS NULL;
CREATE INDEX patient_dup_idx ON patient (lower(last_name), lower(first_name), birth_date) WHERE deleted_at IS NULL;

CREATE TABLE medical_alert_type (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,          -- allergy, chronic, pregnancy ...
    name        text NOT NULL
);

CREATE TABLE patient_alert (                   -- ПАЦ-03, красная плашка
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    alert_type_id   uuid NOT NULL REFERENCES medical_alert_type(id),
    note            text,
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz
);

CREATE TABLE file_object (                     -- ПАЦ-07: файлы в объектном хранилище, в БД метаданные
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    storage_key     text NOT NULL UNIQUE,
    original_name   text NOT NULL,
    mime_type       text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    size_bytes      bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20 * 1024 * 1024),
    sha256          bytea NOT NULL,
    uploaded_by     uuid REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE patient_document (                -- ПАЦ-04, ПАЦ-05, ДОК: согласия, договоры, сканы
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    appointment_id  uuid,                      -- FK добавляется ниже
    kind            text NOT NULL CHECK (kind IN (
                        'pd_consent', 'contract', 'ids', 'health_form', 'plan_signed',
                        'act', 'scan', 'other')),
    signed_at       date,
    valid_until     date,
    file_id         uuid REFERENCES file_object(id),
    data            jsonb,                     -- структурированная анкета здоровья (ПАЦ-04)
    signature_kind  text NOT NULL DEFAULT 'paper' CHECK (signature_kind IN ('paper', 'pep_kiosk', 'pep_app')),
    created_by      uuid REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz
);
CREATE INDEX patient_document_patient_idx ON patient_document (patient_id, kind);

-- =====================================================================
-- Запись (РАС)
-- =====================================================================
CREATE TABLE cancel_reason (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,
    name        text NOT NULL,
    is_active   boolean NOT NULL DEFAULT true
);

CREATE TYPE appointment_status AS ENUM (
    'booked', 'confirmed', 'arrived', 'in_chair', 'completed', 'no_show', 'cancelled'
);

CREATE TABLE appointment (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    doctor_id       uuid NOT NULL REFERENCES employee(id),
    room_id         uuid NOT NULL REFERENCES room(id),
    period          tstzrange NOT NULL,
    status          appointment_status NOT NULL DEFAULT 'booked',
    source_id       uuid REFERENCES lead_source(id),
    cancel_reason_id uuid REFERENCES cancel_reason(id),
    comment         text,
    egisz_status    text,                      -- задел ЕГИСЗ
    created_by      uuid REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    version         integer NOT NULL DEFAULT 1, -- оптимистическая блокировка
    CHECK (NOT isempty(period)),
    -- РАС-04: кресло и врач не могут быть заняты дважды. Отменённые и неявки слот не держат.
    CONSTRAINT appointment_room_no_overlap
        EXCLUDE USING gist (room_id WITH =, period WITH &&) WHERE (status NOT IN ('cancelled', 'no_show')),
    CONSTRAINT appointment_doctor_no_overlap
        EXCLUDE USING gist (doctor_id WITH =, period WITH &&) WHERE (status NOT IN ('cancelled', 'no_show'))
);
CREATE INDEX appointment_patient_idx ON appointment (patient_id);
CREATE INDEX appointment_period_idx ON appointment USING gist (period);

ALTER TABLE patient_document
    ADD CONSTRAINT patient_document_appointment_fk FOREIGN KEY (appointment_id) REFERENCES appointment(id);

CREATE TABLE appointment_history (             -- РАС-06: кто, когда, откуда куда, причина
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    appointment_id  uuid NOT NULL REFERENCES appointment(id),
    changed_by      uuid REFERENCES app_user(id),   -- NULL = система (бот, напоминание)
    changed_at      timestamptz NOT NULL DEFAULT now(),
    action          text NOT NULL CHECK (action IN ('create', 'move', 'status', 'cancel', 'edit')),
    old_period      tstzrange,
    new_period      tstzrange,
    old_status      appointment_status,
    new_status      appointment_status,
    old_doctor_id   uuid,
    new_doctor_id   uuid,
    old_room_id     uuid,
    new_room_id     uuid,
    cancel_reason_id uuid REFERENCES cancel_reason(id),
    channel         text NOT NULL DEFAULT 'staff' CHECK (channel IN ('staff', 'telegram', 'sms', 'link', 'kiosk', 'mobile', 'system'))
);
CREATE INDEX appointment_history_appt_idx ON appointment_history (appointment_id);

-- =====================================================================
-- Прейскурант (ПРС)
-- =====================================================================
CREATE TABLE service_category (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id   uuid REFERENCES service_category(id),
    name        text NOT NULL,                 -- терапия, хирургия, имплантация, ортопедия, гигиена
    sort_order  smallint NOT NULL DEFAULT 0
);

CREATE TABLE service (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id           uuid NOT NULL REFERENCES clinic(id),
    category_id         uuid NOT NULL REFERENCES service_category(id),
    code                text NOT NULL,
    name                text NOT NULL,
    nmu_code            text,                  -- Номенклатура медицинских услуг (приказ 804н)
    default_minutes     smallint NOT NULL DEFAULT 30 CHECK (default_minutes > 0),
    per_tooth           boolean NOT NULL DEFAULT false,
    is_active           boolean NOT NULL DEFAULT true,
    UNIQUE (clinic_id, code)
);

CREATE TABLE service_price (                   -- ПРС-02: цена с даты, история не теряется
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    service_id      uuid NOT NULL REFERENCES service(id),
    price_kop       bigint NOT NULL CHECK (price_kop >= 0),
    valid_from      date NOT NULL,
    created_by      uuid REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (service_id, valid_from)
);

-- =====================================================================
-- Медкарта: приём, диагнозы МКБ-10, зубная формула (ДНВ, ЗФ)
-- =====================================================================
CREATE TABLE icd10 (                           -- справочник МКБ-10 (НСИ Минздрава, OID 1.2.643.5.1.13.13.11.1005)
    code        text PRIMARY KEY,              -- K02.1
    title       text NOT NULL,
    parent_code text REFERENCES icd10(code),
    is_leaf     boolean NOT NULL DEFAULT true,
    is_active   boolean NOT NULL DEFAULT true
);
CREATE INDEX icd10_title_trgm ON icd10 USING gin (lower(title) gin_trgm_ops);

CREATE TABLE encounter (                       -- приём (одна запись на визит)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    appointment_id  uuid NOT NULL UNIQUE REFERENCES appointment(id),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    doctor_id       uuid NOT NULL REFERENCES employee(id),
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    closed_at       timestamptz,
    current_version integer NOT NULL DEFAULT 0,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX encounter_patient_idx ON encounter (patient_id);

CREATE TABLE encounter_version (               -- ДНВ-04: каждая правка после закрытия = новая версия
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    encounter_id    uuid NOT NULL REFERENCES encounter(id),
    version         integer NOT NULL,
    complaints      text,
    anamnesis       text,
    objective       text,
    treatment       text,
    recommendations text,
    change_reason   text,                      -- обязательна для версий после закрытия (проверка в приложении)
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    signature       jsonb,                     -- задел: КЭП врача, СЭМД
    UNIQUE (encounter_id, version)
);

CREATE TABLE encounter_diagnosis (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    encounter_version_id uuid NOT NULL REFERENCES encounter_version(id),
    icd10_code          text NOT NULL REFERENCES icd10(code),
    tooth               smallint CHECK (tooth BETWEEN 11 AND 48),
    kind                text NOT NULL DEFAULT 'main' CHECK (kind IN ('main', 'concomitant', 'complication')),
    note                text
);

CREATE TABLE tooth_status (                    -- ЗФ-02: редактируемый справочник
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,
    name        text NOT NULL,
    color       text,
    is_active   boolean NOT NULL DEFAULT true
);

CREATE TABLE dental_chart (                    -- ЗФ-03: снимок формулы на визит
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    encounter_id    uuid UNIQUE REFERENCES encounter(id),
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dental_chart_tooth (
    chart_id        uuid NOT NULL REFERENCES dental_chart(id) ON DELETE CASCADE,
    tooth           smallint NOT NULL CHECK (tooth IN (
                        11,12,13,14,15,16,17,18, 21,22,23,24,25,26,27,28,
                        31,32,33,34,35,36,37,38, 41,42,43,44,45,46,47,48)),
    status_id       uuid NOT NULL REFERENCES tooth_status(id),
    -- ЗФ-04: поверхности и пародонт добавляются в details без миграции
    -- {"surfaces": {"M": "...", "O": "..."}, "perio": {...}}
    details         jsonb NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (chart_id, tooth)
);

-- =====================================================================
-- План лечения (ПЛН)
-- =====================================================================
CREATE TABLE treatment_plan (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    doctor_id       uuid NOT NULL REFERENCES employee(id),
    status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'agreed', 'in_progress', 'completed', 'cancelled')),
    agreed_at       timestamptz,
    price_date      date NOT NULL DEFAULT current_date,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
-- ПЛН-01: один активный план на пациента
CREATE UNIQUE INDEX treatment_plan_one_active ON treatment_plan (patient_id)
    WHERE status IN ('draft', 'agreed', 'in_progress');

CREATE TABLE treatment_plan_stage (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id     uuid NOT NULL REFERENCES treatment_plan(id) ON DELETE CASCADE,
    position    smallint NOT NULL,
    title       text NOT NULL,
    UNIQUE (plan_id, position)
);

CREATE TABLE treatment_plan_item (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    stage_id        uuid NOT NULL REFERENCES treatment_plan_stage(id) ON DELETE CASCADE,
    service_id      uuid NOT NULL REFERENCES service(id),
    tooth           smallint CHECK (tooth BETWEEN 11 AND 48),
    quantity        integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
    unit_price_kop  bigint NOT NULL CHECK (unit_price_kop >= 0),   -- ПЛН-03: зафиксирована при согласовании
    status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'cancelled'))
);

-- =====================================================================
-- Оказанные услуги, деньги, касса (ДНВ-05, КСС)
-- Модель: лицевой счёт пациента = журнал проводок (ledger). Баланс = сумма проводок.
-- Никаких «полей баланса», которые можно рассинхронизировать.
-- =====================================================================
CREATE TABLE rendered_service (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    encounter_id    uuid NOT NULL REFERENCES encounter(id),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    doctor_id       uuid NOT NULL REFERENCES employee(id),
    service_id      uuid NOT NULL REFERENCES service(id),
    plan_item_id    uuid REFERENCES treatment_plan_item(id),
    tooth           smallint CHECK (tooth BETWEEN 11 AND 48),
    quantity        integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
    unit_price_kop  bigint NOT NULL CHECK (unit_price_kop >= 0),
    discount_kop    bigint NOT NULL DEFAULT 0 CHECK (discount_kop >= 0),
    discount_by     uuid REFERENCES app_user(id),          -- КСС-06: только управляющий
    discount_comment text,
    total_kop       bigint GENERATED ALWAYS AS (unit_price_kop * quantity - discount_kop) STORED,
    rendered_at     timestamptz NOT NULL DEFAULT now(),
    cancelled_at    timestamptz,
    CHECK (discount_kop <= unit_price_kop * quantity),
    CHECK (discount_kop = 0 OR (discount_by IS NOT NULL AND discount_comment IS NOT NULL))
);
CREATE INDEX rendered_service_patient_idx ON rendered_service (patient_id);
CREATE INDEX rendered_service_doctor_date_idx ON rendered_service (doctor_id, rendered_at);

CREATE TABLE cash_shift (                      -- КСС-05: кассовая смена ≈ смена ФН
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    kkt_serial      text NOT NULL,
    fn_shift_number integer,
    opened_by       uuid NOT NULL REFERENCES app_user(id),
    opened_at       timestamptz NOT NULL DEFAULT now(),
    closed_by       uuid REFERENCES app_user(id),
    closed_at       timestamptz,
    z_report        jsonb                      -- итоги Z-отчёта для сверки (критерий приёмки)
);
CREATE UNIQUE INDEX cash_shift_one_open ON cash_shift (clinic_id, kkt_serial) WHERE closed_at IS NULL;

CREATE TABLE payment (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    cash_shift_id   uuid REFERENCES cash_shift(id),
    kind            text NOT NULL CHECK (kind IN ('payment', 'advance', 'refund')),
    amount_kop      bigint NOT NULL CHECK (amount_kop > 0),
    refund_of       uuid REFERENCES payment(id),
    comment         text,
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (kind <> 'refund' OR (refund_of IS NOT NULL AND comment IS NOT NULL))
);

CREATE TABLE payment_tender (                  -- КСС-01: смешанная оплата
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id  uuid NOT NULL REFERENCES payment(id),
    method      text NOT NULL CHECK (method IN ('cash', 'card', 'sbp', 'advance')),
    amount_kop  bigint NOT NULL CHECK (amount_kop > 0),
    rrn         text                           -- номер операции эквайринга / СБП
);

CREATE TABLE payment_allocation (              -- на какие услуги разнесена оплата
    payment_id          uuid NOT NULL REFERENCES payment(id),
    rendered_service_id uuid NOT NULL REFERENCES rendered_service(id),
    amount_kop          bigint NOT NULL CHECK (amount_kop > 0),
    PRIMARY KEY (payment_id, rendered_service_id)
);

CREATE TABLE ledger_entry (                    -- лицевой счёт пациента
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    patient_id      uuid NOT NULL REFERENCES patient(id),
    -- знак: + пациент должен клинике (услуга), − пациент заплатил (оплата, аванс)
    amount_kop      bigint NOT NULL CHECK (amount_kop <> 0),
    kind            text NOT NULL CHECK (kind IN ('service', 'service_cancel', 'payment', 'advance', 'refund', 'discount')),
    rendered_service_id uuid REFERENCES rendered_service(id),
    payment_id      uuid REFERENCES payment(id),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entry_patient_idx ON ledger_entry (patient_id);
-- Баланс пациента: > 0 долг, < 0 аванс (КСС-03, РАС-08)
CREATE VIEW patient_balance AS
    SELECT patient_id, sum(amount_kop) AS balance_kop FROM ledger_entry GROUP BY patient_id;

CREATE TYPE fiscal_status AS ENUM ('pending', 'sent', 'done', 'error', 'needs_correction', 'corrected');

CREATE TABLE fiscal_receipt (                  -- КСС-04, КСС-07
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- = uuid задания в Web-сервере АТОЛ (идемпотентность)
    payment_id      uuid NOT NULL REFERENCES payment(id),
    operation       text NOT NULL CHECK (operation IN ('sell', 'sellReturn', 'sellCorrection', 'sellReturnCorrection')),
    payment_object_method text NOT NULL CHECK (payment_object_method IN ('fullPrepayment', 'fullPayment', 'advanceOffset')),
    request         jsonb NOT NULL,           -- тело задания ДТО, как отправлено
    status          fiscal_status NOT NULL DEFAULT 'pending',
    attempts        smallint NOT NULL DEFAULT 0,
    last_error      text,
    fn_number       text,
    fd_number       bigint,
    fiscal_sign     text,
    receipt_at      timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fiscal_receipt_pending_idx ON fiscal_receipt (status) WHERE status IN ('pending', 'sent', 'error', 'needs_correction');

CREATE TABLE revenue_plan (                    -- ОТЧ-05
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    month       date NOT NULL CHECK (extract(day FROM month) = 1),
    doctor_id   uuid REFERENCES employee(id),  -- NULL = план по клинике
    amount_kop  bigint NOT NULL CHECK (amount_kop >= 0)
);
CREATE UNIQUE INDEX revenue_plan_uq ON revenue_plan (clinic_id, month, coalesce(doctor_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- =====================================================================
-- Повторные визиты и напоминания (ДНВ-07, НПМ)
-- =====================================================================
CREATE TABLE recall_task (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    encounter_id    uuid REFERENCES encounter(id),
    doctor_id       uuid NOT NULL REFERENCES employee(id),
    due_date        date NOT NULL,
    note            text,
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'booked', 'reminded', 'declined', 'closed')),
    booked_appointment_id uuid REFERENCES appointment(id),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recall_task_due_idx ON recall_task (due_date) WHERE status IN ('open', 'reminded');

CREATE TABLE message_template (                -- НПМ-05: без диагнозов и услуг
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,          -- reminder_24h, reminder_2h, recall ...
    channel     text NOT NULL CHECK (channel IN ('sms', 'telegram')),
    body        text NOT NULL,
    is_active   boolean NOT NULL DEFAULT true
);

CREATE TABLE notification (                    -- НПМ-06: журнал отправки
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id      uuid NOT NULL REFERENCES patient(id),
    appointment_id  uuid REFERENCES appointment(id),
    recall_task_id  uuid REFERENCES recall_task(id),
    template_code   text NOT NULL,
    channel         text NOT NULL CHECK (channel IN ('sms', 'telegram')),
    send_after      timestamptz NOT NULL,      -- уже сдвинуто из «тихих часов» 22:00–9:00
    status          text NOT NULL DEFAULT 'scheduled' CHECK (status IN (
                        'scheduled', 'sent', 'delivered', 'failed', 'cancelled', 'skipped_opt_out')),
    provider_msg_id text,
    body            text,
    error           text,
    reply           text,                      -- '1' / '2' / кнопка
    replied_at      timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (appointment_id, template_code)     -- не отправить одно напоминание дважды
);
CREATE INDEX notification_due_idx ON notification (send_after) WHERE status = 'scheduled';

CREATE TABLE confirm_token (                   -- НПМ-03: короткая ссылка подтверждения
    token_hash      bytea PRIMARY KEY,
    appointment_id  uuid NOT NULL REFERENCES appointment(id),
    expires_at      timestamptz NOT NULL,
    used_at         timestamptz
);

-- =====================================================================
-- Шаблоны документов (ДОК-02)
-- =====================================================================
CREATE TABLE document_template (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    code        text NOT NULL,                 -- contract, ids_surgery, pd_consent, plan, act, form_043u ...
    name        text NOT NULL,
    file_id     uuid NOT NULL REFERENCES file_object(id),   -- DOCX с полями {patient.fullName}
    version     integer NOT NULL DEFAULT 1,
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (clinic_id, code, version)
);

CREATE TABLE text_snippet (                    -- ДНВ-02: шаблоны текста врача
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    uuid NOT NULL REFERENCES employee(id),
    field       text NOT NULL CHECK (field IN ('complaints', 'anamnesis', 'objective', 'treatment', 'recommendations')),
    title       text NOT NULL,
    body        text NOT NULL,
    deleted_at  timestamptz
);

-- =====================================================================
-- Журнал действий (АДМ-03): только вставка, приложение не может менять и удалять
-- =====================================================================
CREATE TABLE audit_log (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at          timestamptz NOT NULL DEFAULT now(),
    user_id     uuid,                          -- NULL = система
    session_id  uuid,
    ip          inet,
    action      text NOT NULL,                 -- view, create, update, delete, print, export, login, login_failed
    entity      text NOT NULL,                 -- patient, encounter, payment ...
    entity_id   text,
    patient_id  uuid,                          -- для отчёта «кто открывал карточку»
    diff        jsonb,                         -- {field: [было, стало]}
    prev_hash   bytea,                         -- цепочка хэшей: подмена строки видна при проверке
    hash        bytea
);
CREATE INDEX audit_log_patient_idx ON audit_log (patient_id, at) WHERE patient_id IS NOT NULL;
CREATE INDEX audit_log_user_idx ON audit_log (user_id, at);

CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION audit_log_immutable();

-- Медданные тоже защищаем от физического удаления (НФ-12)
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is forbidden on %: medical and financial records are immutable, use logical delete or a new version',
        TG_OP, TG_TABLE_NAME;
END $$;
CREATE TRIGGER encounter_no_delete BEFORE DELETE ON encounter FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER encounter_version_no_delete BEFORE DELETE ON encounter_version FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER encounter_version_no_update BEFORE UPDATE ON encounter_version FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER patient_no_delete BEFORE DELETE ON patient FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ledger_no_change BEFORE UPDATE OR DELETE ON ledger_entry FOR EACH ROW EXECUTE FUNCTION forbid_change();
