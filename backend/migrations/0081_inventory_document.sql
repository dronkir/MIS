-- Инвентаризация отдельным документом (МАТ-07, решение от 28.12): черновик → проведена или отменена.
-- Отдельной проверки управляющей нет: проводит тот, кто считал.

DROP TRIGGER inventory_guard ON inventory;
DROP TRIGGER inventory_line_no_change ON inventory_line;
DROP INDEX inventory_one_review;
ALTER TABLE inventory
    DROP CONSTRAINT inventory_status_check,
    DROP CONSTRAINT inventory_check,
    DROP CONSTRAINT inventory_check1,
    DROP CONSTRAINT inventory_check2,
    ADD COLUMN responsible_id  uuid,                           -- подписывает ведомость
    ADD COLUMN comment         text,
    ADD COLUMN idempotency_key uuid,                           -- пусто только у документов, созданных до этой миграции
    ADD COLUMN fingerprint     jsonb;

UPDATE inventory SET status = CASE status WHEN 'review' THEN 'draft' WHEN 'rejected' THEN 'cancelled' ELSE status END,
                     responsible_id = (SELECT employee_id FROM app_user u WHERE u.id = created_by);

ALTER TABLE inventory
    ALTER COLUMN responsible_id SET NOT NULL,
    ADD CONSTRAINT inventory_responsible_fk FOREIGN KEY (responsible_id) REFERENCES employee(id),
    ADD CONSTRAINT inventory_status_check CHECK (status IN ('draft', 'applied', 'cancelled')),
    ADD CONSTRAINT inventory_posting_check CHECK ((status = 'applied') = (posting IS NOT NULL)),
    ADD CONSTRAINT inventory_decided_check CHECK ((status = 'draft') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
    ADD CONSTRAINT inventory_reason_check CHECK ((status = 'cancelled') = (btrim(coalesce(reason, '')) <> '')),
    ADD CONSTRAINT inventory_idempotency UNIQUE (clinic_id, idempotency_key);
CREATE UNIQUE INDEX inventory_one_draft ON inventory (warehouse_id) WHERE status = 'draft';

CREATE OR REPLACE FUNCTION inventory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status <> 'draft' THEN
        RAISE EXCEPTION 'inventory is already decided' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_guard BEFORE UPDATE ON inventory FOR EACH ROW EXECUTE FUNCTION inventory_guard();

-- Строка появляется, когда партию посчитали. expected_qty — учётный остаток в этот момент:
-- если он разошёлся со складом, партию потом двигали и считать её нужно заново.
ALTER TABLE inventory_line
    DROP CONSTRAINT inventory_line_expected_qty_check,
    ADD CONSTRAINT inventory_line_expected_qty_check CHECK (expected_qty >= 0),
    ALTER COLUMN position DROP NOT NULL;                       -- больше не заполняется: порядок задаёт экран

CREATE FUNCTION inventory_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM inventory WHERE id IN (OLD.inventory_id, NEW.inventory_id) AND status <> 'draft') THEN
        RAISE EXCEPTION 'inventory is already decided' USING ERRCODE = 'check_violation';
    END IF;
    RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER inventory_line_guard BEFORE INSERT OR UPDATE OR DELETE ON inventory_line FOR EACH ROW EXECUTE FUNCTION inventory_line_guard();
