-- Документы по итогам инвентаризации (МАТ-07, решения от 29.12): недостачу списывает stock_move,
-- излишек и найденные партии ставит на учёт stock_receipt. Остатки меняют только они, сама инвентаризация — нет.

CREATE TABLE inventory_found (                   -- партии, которых нет в учёте склада; в черновике их можно убрать
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    inventory_id    uuid NOT NULL REFERENCES inventory(id),
    material_id     uuid NOT NULL REFERENCES material(id),
    qty             integer NOT NULL CHECK (qty > 0),    -- в единицах расхода
    lot             text NOT NULL DEFAULT '',
    expiry          date,
    idempotency_key uuid NOT NULL,
    fingerprint     jsonb NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (inventory_id, idempotency_key)
);
CREATE TRIGGER inventory_found_guard BEFORE INSERT OR UPDATE OR DELETE ON inventory_found FOR EACH ROW EXECUTE FUNCTION inventory_line_guard();

CREATE TABLE stock_receipt (                     -- оприходование; отдельно не отменяется
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id         uuid NOT NULL REFERENCES clinic(id),
    seq               integer NOT NULL,
    posting           bigint NOT NULL DEFAULT nextval('stock_posting_seq'),
    date              date NOT NULL,
    warehouse_id      uuid NOT NULL REFERENCES warehouse(id),
    inventory_id      uuid NOT NULL UNIQUE REFERENCES inventory(id),
    created_by        uuid NOT NULL REFERENCES app_user(id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    prices_checked_at timestamptz,               -- управляющая проверила цены новых партий
    prices_checked_by uuid REFERENCES app_user(id),
    UNIQUE (clinic_id, seq),
    CHECK ((prices_checked_at IS NULL) = (prices_checked_by IS NULL))
);
CREATE FUNCTION stock_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF to_jsonb(NEW) - '{prices_checked_at,prices_checked_by}'::text[] IS DISTINCT FROM to_jsonb(OLD) - '{prices_checked_at,prices_checked_by}'::text[] THEN
        RAISE EXCEPTION 'stock receipt cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_receipt_guard BEFORE UPDATE ON stock_receipt FOR EACH ROW EXECUTE FUNCTION stock_receipt_guard();
CREATE TRIGGER stock_receipt_no_delete BEFORE DELETE ON stock_receipt FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE stock_receipt_line (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- у найденной партии совпадает с inventory_found.id
    receipt_id      uuid NOT NULL REFERENCES stock_receipt(id),
    position        smallint NOT NULL,
    batch_id        uuid REFERENCES stock_batch(id),     -- излишек в известной партии; пусто — новая партия
    material_id     uuid NOT NULL REFERENCES material(id),
    qty             integer NOT NULL CHECK (qty > 0),
    lot             text NOT NULL DEFAULT '',
    expiry          date,
    pack_price_kop  bigint NOT NULL CHECK (pack_price_kop >= 0),
    UNIQUE (receipt_id, position)
);
CREATE FUNCTION stock_receipt_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.batch_id IS NOT NULL OR to_jsonb(NEW) - 'pack_price_kop' IS DISTINCT FROM to_jsonb(OLD) - 'pack_price_kop' THEN
        RAISE EXCEPTION 'only the price of a found batch can be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_receipt_line_guard BEFORE UPDATE ON stock_receipt_line FOR EACH ROW EXECUTE FUNCTION stock_receipt_line_guard();
CREATE TRIGGER stock_receipt_line_no_delete BEFORE DELETE ON stock_receipt_line FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Партия приходит либо поставкой, либо оприходованием. lot_id — её происхождение, общее для всех складов.
ALTER TABLE stock_batch
    ALTER COLUMN supply_line_id DROP NOT NULL,
    ADD COLUMN receipt_line_id uuid REFERENCES stock_receipt_line(id),
    ADD COLUMN lot_id uuid NOT NULL GENERATED ALWAYS AS (coalesce(supply_line_id, receipt_line_id)) STORED,
    ADD CONSTRAINT stock_batch_origin CHECK (num_nonnulls(supply_line_id, receipt_line_id) = 1),
    ADD CONSTRAINT stock_batch_lot_uq UNIQUE (lot_id, warehouse_id),
    DROP CONSTRAINT stock_batch_supply_line_id_warehouse_id_key;

CREATE VIEW stock_lot AS
    SELECT l.id, l.material_id, l.lot, l.expiry, l.pack_price_kop, s.posting, l.position
      FROM supply_line l JOIN supply s ON s.id = l.supply_id
    UNION ALL
    SELECT l.id, l.material_id, l.lot, l.expiry, l.pack_price_kop, r.posting, l.position
      FROM stock_receipt_line l JOIN stock_receipt r ON r.id = l.receipt_id
     WHERE l.batch_id IS NULL;

ALTER TABLE stock_move
    ADD COLUMN inventory_id uuid UNIQUE REFERENCES inventory(id),
    ADD COLUMN cause text,                       -- чем объясняется недостача
    ALTER COLUMN idempotency_key DROP NOT NULL,
    ALTER COLUMN fingerprint DROP NOT NULL,
    ADD CONSTRAINT stock_move_key CHECK ((inventory_id IS NULL) = (idempotency_key IS NOT NULL) AND (idempotency_key IS NULL) = (fingerprint IS NULL)),
    ADD CONSTRAINT stock_move_inventory CHECK (CASE WHEN inventory_id IS NULL THEN cause IS NULL
        ELSE kind = 'writeoff' AND btrim(coalesce(cause, '')) <> '' AND cancelled_at IS NULL END);

-- Инвентаризации, проведённые раньше: остатки уже изменены, документы добавляются задним числом.
INSERT INTO stock_move (clinic_id, seq, posting, kind, date, from_id, reason, inventory_id, cause, created_by, created_at)
SELECT i.clinic_id, (SELECT coalesce(max(seq), 0) FROM stock_move m WHERE m.clinic_id = i.clinic_id) + row_number() OVER (PARTITION BY i.clinic_id ORDER BY i.posting),
       i.posting, 'writeoff', i.date, i.warehouse_id, 'Недостача', i.id, 'Причина не установлена', i.decided_by, i.decided_at
  FROM inventory i
 WHERE i.status = 'applied' AND EXISTS (SELECT 1 FROM inventory_line l WHERE l.inventory_id = i.id AND l.counted_qty < l.expected_qty);
INSERT INTO stock_move_lot (move_id, batch_id, position, qty)
SELECT m.id, l.batch_id, row_number() OVER (PARTITION BY m.id ORDER BY l.batch_id) - 1, l.expected_qty - l.counted_qty
  FROM stock_move m JOIN inventory_line l ON l.inventory_id = m.inventory_id
 WHERE l.counted_qty < l.expected_qty;
INSERT INTO stock_receipt (clinic_id, seq, posting, date, warehouse_id, inventory_id, created_by, created_at, prices_checked_at, prices_checked_by)
SELECT i.clinic_id, row_number() OVER (PARTITION BY i.clinic_id ORDER BY i.posting), i.posting, i.date, i.warehouse_id, i.id, i.decided_by, i.decided_at, i.decided_at, i.decided_by
  FROM inventory i
 WHERE i.status = 'applied' AND EXISTS (SELECT 1 FROM inventory_line l WHERE l.inventory_id = i.id AND l.counted_qty > l.expected_qty);
INSERT INTO stock_receipt_line (receipt_id, position, batch_id, material_id, qty, lot, expiry, pack_price_kop)
SELECT r.id, row_number() OVER (PARTITION BY r.id ORDER BY l.batch_id) - 1, l.batch_id, s.material_id, l.counted_qty - l.expected_qty, s.lot, s.expiry, s.pack_price_kop
  FROM stock_receipt r JOIN inventory_line l ON l.inventory_id = r.inventory_id JOIN stock_batch b ON b.id = l.batch_id JOIN supply_line s ON s.id = b.supply_line_id
 WHERE l.counted_qty > l.expected_qty;
