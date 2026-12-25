-- Блок Е «Касса» (КСС-01…07).
--
-- 1. Деньги неизменны: оплата, способы, разнесение и проводки только добавляются. Возврат — новая операция.
-- 2. Повтор запроса не создаёт вторую оплату: ключ операции уникален в клинике.
-- 3. Долг и аванс считаются из операций, отдельного поля баланса нет.
-- 4. Всё, что печатает касса, проходит одну очередь (fiscal_receipt) в порядке seq.

-- =====================================================================
-- Начисления
-- =====================================================================
-- Когда остаток по услуге ушёл в кредит чеком «Передача в кредит» или «Частичный расчёт и кредит».
-- Пока пусто, услуга ждёт кассира в очереди «К оплате».
ALTER TABLE rendered_service ADD COLUMN credited_at timestamptz;

ALTER TABLE ledger_entry ADD CONSTRAINT ledger_entry_source CHECK (rendered_service_id IS NOT NULL OR payment_id IS NOT NULL);
CREATE UNIQUE INDEX ledger_entry_service_once ON ledger_entry (rendered_service_id) WHERE kind = 'service';

-- Приёмы, закрытые до появления кассы.
INSERT INTO ledger_entry (patient_id, amount_kop, kind, rendered_service_id, created_at)
SELECT patient_id, total_kop, 'service', id, rendered_at FROM rendered_service WHERE cancelled_at IS NULL AND total_kop > 0;

-- =====================================================================
-- Смена. Касса в клинике одна; заводской номер придёт от ККТ.
-- =====================================================================
DROP INDEX cash_shift_one_open;
ALTER TABLE cash_shift
    ADD COLUMN number integer NOT NULL,
    ALTER COLUMN kkt_serial DROP NOT NULL,
    ADD CONSTRAINT cash_shift_number_uq UNIQUE (clinic_id, number),
    ADD CONSTRAINT cash_shift_closed CHECK ((closed_at IS NULL) = (closed_by IS NULL));
CREATE UNIQUE INDEX cash_shift_one_open ON cash_shift (clinic_id) WHERE closed_at IS NULL;

-- =====================================================================
-- Операции с деньгами
-- =====================================================================
ALTER TABLE payment
    ADD COLUMN appointment_id  uuid REFERENCES appointment(id),
    ADD COLUMN idempotency_key uuid NOT NULL,
    -- Что просили в первый раз: тот же ключ с другой суммой — ошибка, а не «уже проведено».
    ADD COLUMN fingerprint     jsonb NOT NULL,
    ALTER COLUMN cash_shift_id SET NOT NULL,
    ADD CONSTRAINT payment_once UNIQUE (clinic_id, idempotency_key);
CREATE INDEX payment_patient_idx ON payment (patient_id, created_at);
CREATE INDEX payment_shift_idx ON payment (cash_shift_id);
CREATE INDEX payment_refund_idx ON payment (refund_of) WHERE refund_of IS NOT NULL;
ALTER TABLE payment_tender ADD CONSTRAINT payment_tender_method_uq UNIQUE (payment_id, method);
CREATE INDEX payment_allocation_service_idx ON payment_allocation (rendered_service_id);

CREATE TRIGGER payment_no_change BEFORE UPDATE OR DELETE ON payment FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payment_tender_no_change BEFORE UPDATE OR DELETE ON payment_tender FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payment_allocation_no_change BEFORE UPDATE OR DELETE ON payment_allocation FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Долг и аванс
-- =====================================================================
CREATE FUNCTION rendered_paid(rendered uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT coalesce(sum(CASE p.kind WHEN 'refund' THEN -a.amount_kop ELSE a.amount_kop END), 0)::bigint
      FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
     WHERE a.rendered_service_id = rendered
$$;

-- Аванс: внесено, минус зачтено в услуги, минус возвращено. Возврат услуги, оплаченной авансом, возвращает аванс.
CREATE FUNCTION patient_advance(patient uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT coalesce(sum(CASE
               WHEN p.kind = 'advance' THEN t.amount_kop
               WHEN p.kind = 'payment' AND t.method = 'advance' THEN -t.amount_kop
               WHEN p.kind = 'refund' AND src.kind = 'advance' THEN -t.amount_kop
               WHEN p.kind = 'refund' AND t.method = 'advance' THEN t.amount_kop
               ELSE 0 END), 0)::bigint
      FROM payment p JOIN payment_tender t ON t.payment_id = p.id LEFT JOIN payment src ON src.id = p.refund_of
     WHERE p.patient_id = patient
$$;

-- Долг (КСС-03): то, что ушло в кредит, и неоплаченное за прошлые дни. Сегодняшнее неоплаченное — ещё не долг.
CREATE VIEW patient_money AS
    SELECT p.id AS patient_id,
           (SELECT coalesce(sum(r.total_kop - rendered_paid(r.id)), 0)::bigint
              FROM rendered_service r
             WHERE r.patient_id = p.id AND r.cancelled_at IS NULL
               AND (r.credited_at IS NOT NULL
                    OR r.rendered_at < date_trunc('day', now() AT TIME ZONE c.timezone) AT TIME ZONE c.timezone)) AS debt_kop,
           patient_advance(p.id) AS advance_kop
      FROM patient p JOIN clinic c ON c.id = p.clinic_id;

-- Последний рубеж, если ошибётся сервис: нельзя принять за услугу больше её цены, вернуть больше принятого
-- и зачесть аванс, которого нет.
CREATE FUNCTION rendered_money_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    r rendered_service;
    paid bigint;
BEGIN
    IF TG_TABLE_NAME = 'payment_allocation' THEN
        SELECT * INTO r FROM rendered_service WHERE id = NEW.rendered_service_id FOR UPDATE;
        IF r.patient_id <> (SELECT patient_id FROM payment WHERE id = NEW.payment_id) THEN
            RAISE EXCEPTION 'payment of another patient' USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        r := NEW;
    END IF;
    paid := rendered_paid(r.id);
    IF paid < 0 OR paid > r.unit_price_kop * r.quantity - r.discount_kop THEN
        RAISE EXCEPTION 'paid amount is out of range' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER payment_allocation_guard AFTER INSERT ON payment_allocation FOR EACH ROW EXECUTE FUNCTION rendered_money_guard();
CREATE TRIGGER rendered_service_money_guard AFTER UPDATE OF discount_kop, unit_price_kop, quantity ON rendered_service
    FOR EACH ROW EXECUTE FUNCTION rendered_money_guard();

CREATE FUNCTION advance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    owner uuid := (SELECT patient_id FROM payment WHERE id = NEW.payment_id);
BEGIN
    PERFORM 1 FROM patient WHERE id = owner FOR UPDATE;
    IF patient_advance(owner) < 0 THEN
        RAISE EXCEPTION 'advance is not enough' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER payment_tender_advance_guard AFTER INSERT ON payment_tender FOR EACH ROW EXECUTE FUNCTION advance_guard();

-- =====================================================================
-- Скидки (КСС-06)
-- =====================================================================
CREATE TABLE discount_preset (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    name        text NOT NULL CHECK (btrim(name) <> ''),
    percent     smallint NOT NULL CHECK (percent BETWEEN 1 AND 99),
    max_kop     bigint CHECK (max_kop > 0),    -- предел скидки на визит; пусто — без предела
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (clinic_id, name)
);

CREATE TABLE discount_request (                -- разовая скидка: администратор просит, управляющая решает у себя
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id      uuid NOT NULL REFERENCES clinic(id),
    appointment_id uuid NOT NULL REFERENCES appointment(id),
    percent        smallint NOT NULL CHECK (percent BETWEEN 1 AND 50),
    reason         text NOT NULL CHECK (btrim(reason) <> ''),
    status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
    requested_by   uuid NOT NULL REFERENCES app_user(id),
    requested_at   timestamptz NOT NULL DEFAULT now(),
    decided_by     uuid REFERENCES app_user(id),
    decided_at     timestamptz,
    CHECK ((status = 'pending') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL))
);
CREATE UNIQUE INDEX discount_request_live ON discount_request (appointment_id) WHERE status <> 'declined';

-- =====================================================================
-- Очередь кассы (КСС-04, 05, 07). id — номер задания в Web-сервере АТОЛ: повтор не пробьёт второй чек.
-- =====================================================================
ALTER TABLE fiscal_receipt
    DROP CONSTRAINT fiscal_receipt_operation_check,
    DROP COLUMN payment_object_method,         -- признак расчёта у каждой строки свой
    ALTER COLUMN payment_id DROP NOT NULL,     -- «Передача в кредит» и смена идут без оплаты
    ALTER COLUMN request DROP NOT NULL,        -- появляется при отправке
    ADD COLUMN seq            bigint GENERATED ALWAYS AS IDENTITY,
    ADD COLUMN clinic_id      uuid NOT NULL REFERENCES clinic(id),
    ADD COLUMN cash_shift_id  uuid NOT NULL REFERENCES cash_shift(id),
    ADD COLUMN patient_id     uuid REFERENCES patient(id),
    ADD COLUMN appointment_id uuid REFERENCES appointment(id),
    ADD COLUMN created_by     uuid NOT NULL REFERENCES app_user(id),
    -- Состав чека для экрана: {"title", "lines": [{"name","amountKop","paidKop","attribute"}], "tenders": [{"method","amountKop"}], "eReceiptTo"}
    ADD COLUMN content        jsonb,
    ADD COLUMN corrects       uuid REFERENCES fiscal_receipt(id),
    ADD COLUMN result         jsonb,
    ADD CONSTRAINT fiscal_receipt_operation CHECK (operation IN
        ('sell', 'sellReturn', 'sellCorrection', 'sellReturnCorrection', 'openShift', 'closeShift', 'reportX')),
    ADD CONSTRAINT fiscal_receipt_content CHECK ((operation IN ('openShift', 'closeShift', 'reportX')) = (content IS NULL)
        AND (content IS NULL) = (patient_id IS NULL)),
    ADD CONSTRAINT fiscal_receipt_corrects CHECK ((operation LIKE '%Correction') = (corrects IS NOT NULL));
DROP INDEX fiscal_receipt_pending_idx;
CREATE INDEX fiscal_receipt_queue_idx ON fiscal_receipt (clinic_id, seq) WHERE status IN ('pending', 'sent', 'needs_correction');
CREATE INDEX fiscal_receipt_patient_idx ON fiscal_receipt (patient_id, seq);
CREATE INDEX fiscal_receipt_payment_idx ON fiscal_receipt (payment_id);
-- На один непробитый чек — один чек коррекции. Неудавшаяся коррекция не мешает следующей.
CREATE UNIQUE INDEX fiscal_receipt_one_correction ON fiscal_receipt (corrects) WHERE status <> 'error';
CREATE TRIGGER fiscal_receipt_no_delete BEFORE DELETE ON fiscal_receipt FOR EACH ROW EXECUTE FUNCTION forbid_change();
