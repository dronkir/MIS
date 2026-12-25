-- Блок Г «Запись» (РАС-01, РАС-03…09, КЦ-02, КЦ-04, КЦ-08): услуги и отметки визита, лист ожидания,
-- технический перерыв, обязательный текст для пациента.

-- =====================================================================
-- Визит. Кто и когда перевёл его в текущее состояние, хранится в самой строке:
-- сетке это нужно на каждом показе. Полная история — в appointment_history.
-- =====================================================================
ALTER TABLE appointment
    ADD COLUMN title               text NOT NULL DEFAULT 'Приём' CHECK (btrim(title) <> ''),
    ADD COLUMN cancel_requested_at timestamptz,          -- пациент попросил отменить: слот держится, пока сотрудник не решит
    ADD COLUMN confirmed_at        timestamptz,
    ADD COLUMN confirmed_by        uuid REFERENCES app_user(id),  -- NULL — пациент сам ответил на напоминание
    ADD COLUMN arrived_at          timestamptz,
    ADD COLUMN started_at          timestamptz,
    ADD COLUMN closed_at           timestamptz,
    ADD COLUMN cancelled_at        timestamptz,
    ADD COLUMN cancelled_by        uuid REFERENCES app_user(id);

UPDATE appointment SET confirmed_at = updated_at WHERE status = 'confirmed';
UPDATE appointment SET cancelled_at = updated_at,
       cancel_reason_id = coalesce(cancel_reason_id, (SELECT id FROM cancel_reason WHERE code = 'other'))
 WHERE status = 'cancelled';

ALTER TABLE appointment
    ADD CONSTRAINT appointment_confirmed CHECK (CASE status
        WHEN 'confirmed' THEN confirmed_at IS NOT NULL
        WHEN 'booked' THEN confirmed_at IS NULL
        ELSE true END),
    ADD CONSTRAINT appointment_confirmed_by CHECK (confirmed_by IS NULL OR confirmed_at IS NOT NULL),
    -- РАС-06: отмены без причины не бывает.
    ADD CONSTRAINT appointment_cancelled CHECK (CASE status
        WHEN 'cancelled' THEN cancelled_at IS NOT NULL AND cancel_reason_id IS NOT NULL
        ELSE cancelled_at IS NULL AND cancelled_by IS NULL END),
    ADD CONSTRAINT appointment_cancel_request CHECK (cancel_requested_at IS NULL OR status IN ('booked', 'confirmed'));

CREATE TRIGGER appointment_no_delete BEFORE DELETE ON appointment FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER appointment_history_no_change BEFORE UPDATE OR DELETE ON appointment_history
    FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- На что записан. Оказанное врачом — rendered_service, это разные вещи.
CREATE TABLE appointment_service (
    appointment_id  uuid NOT NULL REFERENCES appointment(id),
    service_id      uuid NOT NULL REFERENCES service(id),
    position        smallint NOT NULL,
    PRIMARY KEY (appointment_id, service_id)
);

-- =====================================================================
-- Технический перерыв: запись закрыта во всех кабинетах, смены врачей идут сквозь него.
-- NULL — перерыва нет. Экрана настройки пока нет.
-- =====================================================================
ALTER TABLE clinic
    ADD COLUMN break_start time DEFAULT '15:00',
    ADD COLUMN break_end   time DEFAULT '16:00',
    ADD CONSTRAINT clinic_break CHECK ((break_start IS NULL) = (break_end IS NULL) AND break_start < break_end);

-- =====================================================================
-- Лист ожидания (РАС-09). Строки не удаляются: снятие — это статус с причиной.
-- =====================================================================
CREATE TABLE waitlist_entry (
    id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id                uuid NOT NULL REFERENCES clinic(id),
    patient_id               uuid NOT NULL REFERENCES patient(id),
    specialty_id             uuid NOT NULL REFERENCES specialty(id),
    doctor_id                uuid REFERENCES employee(id),       -- NULL — любой врач специализации
    period_from              date NOT NULL,
    period_to                date NOT NULL,
    complaint                text,
    note                     text,
    cancelled_appointment_id uuid UNIQUE REFERENCES appointment(id),  -- внесён при отмене этого визита
    status                   text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'booked', 'removed')),
    appointment_id           uuid REFERENCES appointment(id),    -- визит, на который записан из листа
    created_by               uuid NOT NULL REFERENCES app_user(id),
    created_at               timestamptz NOT NULL DEFAULT now(),
    removed_by               uuid REFERENCES app_user(id),
    removed_at               timestamptz,
    remove_reason            text,
    CHECK (period_to >= period_from),
    CONSTRAINT waitlist_booked CHECK ((status = 'booked') = (appointment_id IS NOT NULL)),
    CONSTRAINT waitlist_removed CHECK (CASE status
        WHEN 'removed' THEN removed_by IS NOT NULL AND removed_at IS NOT NULL AND btrim(coalesce(remove_reason, '')) <> ''
        ELSE num_nonnulls(removed_by, removed_at, remove_reason) = 0 END)
);
CREATE INDEX waitlist_waiting_idx ON waitlist_entry (clinic_id, period_from) WHERE status = 'waiting';
CREATE INDEX waitlist_doctor_idx ON waitlist_entry (doctor_id) WHERE status = 'waiting';
CREATE INDEX waitlist_patient_idx ON waitlist_entry (patient_id) WHERE status = 'waiting';
CREATE TRIGGER waitlist_entry_no_delete BEFORE DELETE ON waitlist_entry FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Текст, который оператор озвучивает после записи. Редакции не меняются: в журнале действий
-- остаётся номер той, которую прочитали пациенту. Действует последняя.
-- =====================================================================
CREATE TABLE booking_script (
    version           integer PRIMARY KEY CHECK (version > 0),
    text              text NOT NULL CHECK (btrim(text) <> ''),
    first_visit_text  text NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER booking_script_no_change BEFORE UPDATE OR DELETE ON booking_script FOR EACH ROW EXECUTE FUNCTION forbid_change();
INSERT INTO booking_script (version, text, first_visit_text) VALUES (1,
    'Вы записаны к врачу {doctor} ({specialty}) на {date} в {time}. Адрес: {address}. '
    'Предварительная стоимость: {price}, точную сумму назовёт врач после осмотра. '
    'Если планы изменятся, пожалуйста, предупредите нас не позднее чем за 24 часа. '
    'Накануне придёт напоминание — ответьте на него, чтобы подтвердить визит.',
    'Вы у нас впервые: приходите за 10–15 минут, чтобы оформить договор и согласия. Возьмите паспорт; '
    'если записываете ребёнка — свидетельство о рождении и паспорт родителя.');
