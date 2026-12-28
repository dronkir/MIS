-- Блок З «Напоминания» (НПМ-01…06, ДНВ-07): настройки, очередь отправки, ответы пациентов, звонки.

-- =====================================================================
-- Настройки клиники. Нет строки — действуют значения по умолчанию из кода (reminder-rules.ts).
-- message_template заменена: в ней не было ни клиники, ни срока, и никто в неё не писал.
-- =====================================================================
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM message_template) THEN
        RAISE EXCEPTION 'message_template is not empty: move templates to reminder_settings first';
    END IF;
END $$;
DROP TABLE message_template;

CREATE TABLE reminder_settings (
    clinic_id   uuid PRIMARY KEY REFERENCES clinic(id),
    quiet_from  time NOT NULL,
    quiet_to    time NOT NULL,
    -- {"visit_24h": {"value", "enabled", "template"}, "visit_2h": …, "recall": …}
    rules       jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object'),
    updated_by  uuid NOT NULL REFERENCES app_user(id),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (quiet_from <> quiet_to)
);

-- =====================================================================
-- Каналы: сначала SMS, потом MAX. Telegram не используем (docs/adr/0008).
-- Кто был на Telegram, получает SMS. Ответы из MAX в appointment_history разрешит миграция, которая его подключит:
-- её список каналов уже меняет 0110, а порядок применения 0090 и 0110 на разных базах разный.
-- =====================================================================
UPDATE patient SET notify_channel = 'sms' WHERE notify_channel = 'telegram';
ALTER TABLE patient
    DROP CONSTRAINT patient_notify_channel_check,
    ADD CONSTRAINT patient_notify_channel_check CHECK (notify_channel IN ('sms', 'max', 'none'));
UPDATE notification SET channel = 'sms' WHERE channel = 'telegram';
ALTER TABLE notification
    DROP CONSTRAINT notification_channel_check,
    ADD CONSTRAINT notification_channel_check CHECK (channel IN ('sms', 'max'));

-- =====================================================================
-- Очередь и журнал отправки. Строка появляется, когда напоминанию пора уйти, а не при записи:
-- перенос, отмена и смена настроек ничего не должны отзывать.
-- =====================================================================
ALTER TABLE notification
    ADD COLUMN clinic_id   uuid REFERENCES clinic(id),
    ADD COLUMN visit_start timestamptz,          -- о каком времени предупредили: после переноса напоминаем заново
    ADD COLUMN expires_at  timestamptz,          -- позже отправлять бессмысленно
    ADD COLUMN attempts    integer NOT NULL DEFAULT 0,
    ADD COLUMN sent_at     timestamptz,
    ADD COLUMN address     text;                 -- номер, на который ушло: по нему узнаём ответ
UPDATE notification n SET
    clinic_id = (SELECT clinic_id FROM patient WHERE id = n.patient_id),
    visit_start = (SELECT lower(period) FROM appointment WHERE id = n.appointment_id),
    expires_at = n.send_after;
ALTER TABLE notification
    ALTER COLUMN clinic_id SET NOT NULL,
    ALTER COLUMN expires_at SET NOT NULL,
    ALTER COLUMN channel DROP NOT NULL,          -- нет согласия — нет и канала
    DROP CONSTRAINT notification_appointment_id_template_code_key,
    ADD CONSTRAINT notification_visit_once UNIQUE (appointment_id, template_code, visit_start),
    ADD CONSTRAINT notification_recall_once UNIQUE (recall_task_id, template_code),
    ADD CONSTRAINT notification_template CHECK (template_code IN ('visit_24h', 'visit_2h', 'recall')),
    ADD CONSTRAINT notification_subject CHECK (CASE template_code
        WHEN 'recall' THEN recall_task_id IS NOT NULL AND appointment_id IS NULL
        ELSE appointment_id IS NOT NULL AND visit_start IS NOT NULL AND recall_task_id IS NULL END),
    ADD CONSTRAINT notification_reply CHECK (reply IN ('yes', 'no')),
    ADD CONSTRAINT notification_replied CHECK ((reply IS NULL) = (replied_at IS NULL)),
    ADD CONSTRAINT notification_sent CHECK (status NOT IN ('sent', 'delivered')
        OR (sent_at IS NOT NULL AND address IS NOT NULL AND channel IS NOT NULL AND body IS NOT NULL));
COMMENT ON COLUMN notification.reply IS 'yes — придёт, no — просит отменить';
CREATE INDEX notification_log_idx ON notification (clinic_id, created_at DESC);
CREATE INDEX notification_address_idx ON notification (address, sent_at DESC) WHERE address IS NOT NULL;
CREATE UNIQUE INDEX notification_provider_idx ON notification (channel, provider_msg_id) WHERE provider_msg_id IS NOT NULL;
CREATE TRIGGER notification_no_delete BEFORE DELETE ON notification FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- «Просят отменить визит»: список опрашивает каждый открытый экран администратора.
CREATE INDEX appointment_cancel_request_idx ON appointment (clinic_id) WHERE cancel_requested_at IS NOT NULL;

-- Шлюзом занимается worker, а состояние показывает api: это разные процессы.
CREATE TABLE gateway_status (
    channel     text PRIMARY KEY CHECK (channel IN ('sms', 'max')),
    name        text NOT NULL,
    online      boolean NOT NULL,
    checked_at  timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- Звонки о повторном визите (ДНВ-07). Срок, который назначил врач, перезвон не меняет.
-- =====================================================================
ALTER TABLE recall_task ADD COLUMN call_on date;    -- пациент попросил перезвонить в этот день
CREATE INDEX recall_task_patient_idx ON recall_task (patient_id) WHERE status IN ('open', 'reminded');
CREATE TRIGGER recall_task_no_delete BEFORE DELETE ON recall_task FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE recall_attempt (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recall_task_id  uuid NOT NULL REFERENCES recall_task(id),
    at              timestamptz NOT NULL DEFAULT now(),
    called_by       uuid NOT NULL REFERENCES app_user(id),
    outcome         text NOT NULL CHECK (outcome IN ('no_answer', 'call_later', 'declined')),
    next_date       date,
    note            text CHECK (btrim(note) <> ''),
    CHECK ((outcome = 'call_later') = (next_date IS NOT NULL)),
    CHECK (outcome <> 'declined' OR note IS NOT NULL)
);
CREATE INDEX recall_attempt_task_idx ON recall_attempt (recall_task_id, id);
CREATE TRIGGER recall_attempt_no_change BEFORE UPDATE OR DELETE ON recall_attempt FOR EACH ROW EXECUTE FUNCTION forbid_change();
