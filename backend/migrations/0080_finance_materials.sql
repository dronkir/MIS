-- Блок Ж «Финансы и материалы» (ФИН-01…07, МАТ-01…08).
--
-- 1. Документы не удаляются и не правятся: ошибка исправляется отменой с причиной.
-- 2. Оплаты пациентов здесь не хранятся: «Финансы» читают их из payment, поэтому разойтись с кассой они не могут.
-- 3. Название, серия, срок и цена партии берутся из строки поступления, своих копий у остатка нет.
-- 4. Все изменения блока в одной клинике идут по очереди: первой блокируется строка books.

-- Разрешено менять только перечисленные колонки, а отменённый документ не меняется вовсе.
CREATE FUNCTION document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.cancelled_at IS NOT NULL OR to_jsonb(NEW) - TG_ARGV::text[] IS DISTINCT FROM to_jsonb(OLD) - TG_ARGV::text[] THEN
        RAISE EXCEPTION 'document % cannot be changed, only cancelled', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

-- =====================================================================
-- Учёт клиники и поставщики
-- =====================================================================
CREATE TABLE books (
    clinic_id       uuid PRIMARY KEY REFERENCES clinic(id),
    start_date      date NOT NULL,               -- раньше этого дня операций быть не может
    closed_through  date,                        -- ФИН-06: период закрыт по этот день включительно
    CHECK (closed_through >= start_date)
);

CREATE TABLE supplier (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    name        text NOT NULL CHECK (btrim(name) <> ''),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supplier_name_uq ON supplier (clinic_id, lower(name));

-- =====================================================================
-- Материалы и склады (МАТ-01, МАТ-08)
-- =====================================================================
CREATE TABLE material (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    name            text NOT NULL CHECK (btrim(name) <> ''),
    category        text NOT NULL CHECK (btrim(category) <> ''),
    unit            text NOT NULL CHECK (btrim(unit) <> ''),         -- единица расхода: в ней считается остаток
    pack_unit       text NOT NULL CHECK (btrim(pack_unit) <> ''),
    pack_size       integer NOT NULL CHECK (pack_size > 0),
    min_qty         integer NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
    is_medicine     boolean NOT NULL DEFAULT false,
    pack_price_kop  bigint NOT NULL DEFAULT 0 CHECK (pack_price_kop >= 0),  -- последняя сверенная цена; 0 — ещё не покупали
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX material_name_uq ON material (clinic_id, lower(name));

CREATE FUNCTION material_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.unit, NEW.pack_unit, NEW.pack_size) IS DISTINCT FROM (OLD.unit, OLD.pack_unit, OLD.pack_size) THEN
        RAISE EXCEPTION 'unit and pack size are fixed: stock and prices are counted in them' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER material_guard BEFORE UPDATE ON material FOR EACH ROW EXECUTE FUNCTION material_guard();
CREATE TRIGGER material_no_delete BEFORE DELETE ON material FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE warehouse (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    name        text NOT NULL CHECK (btrim(name) <> ''),
    sort_order  integer NOT NULL DEFAULT 100,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX warehouse_name_uq ON warehouse (clinic_id, lower(name));

-- =====================================================================
-- Заказы (МАТ-02)
-- =====================================================================
CREATE TABLE material_order (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    seq             integer NOT NULL,
    supplier_id     uuid NOT NULL REFERENCES supplier(id),
    status          text NOT NULL CHECK (status IN ('review', 'approved', 'partial', 'received', 'rejected', 'cancelled')),
    comment         text,
    reason          text,                        -- почему отклонён, отменён или закрыт с недопоставкой
    idempotency_key uuid NOT NULL,
    fingerprint     jsonb NOT NULL,
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    decided_by      uuid REFERENCES app_user(id),
    decided_at      timestamptz,
    UNIQUE (clinic_id, seq),
    UNIQUE (clinic_id, idempotency_key),
    CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
    CHECK (status IN ('review', 'cancelled') OR decided_at IS NOT NULL),
    CHECK (status NOT IN ('rejected', 'cancelled') OR btrim(coalesce(reason, '')) <> '')
);
CREATE TRIGGER material_order_no_delete BEFORE DELETE ON material_order FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE material_order_line (
    order_id        uuid NOT NULL REFERENCES material_order(id),
    material_id     uuid NOT NULL REFERENCES material(id),
    position        smallint NOT NULL,
    packs           integer NOT NULL CHECK (packs > 0),
    received_packs  integer NOT NULL DEFAULT 0,
    pack_price_kop  bigint NOT NULL CHECK (pack_price_kop >= 0),    -- последняя цена на момент заказа
    PRIMARY KEY (order_id, material_id),
    CONSTRAINT material_order_line_received CHECK (received_packs BETWEEN 0 AND packs)
);

-- =====================================================================
-- Поступления и остатки (МАТ-03)
-- =====================================================================
-- Общий порядок складских документов: по нему видно, что было до инвентаризации, а что после.
CREATE SEQUENCE stock_posting_seq;

CREATE TABLE supply (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id         uuid NOT NULL REFERENCES clinic(id),
    seq               integer NOT NULL,
    posting           bigint NOT NULL DEFAULT nextval('stock_posting_seq'),
    date              date NOT NULL,
    supplier_id       uuid NOT NULL REFERENCES supplier(id),
    invoice_no        text NOT NULL CHECK (btrim(invoice_no) <> ''),
    order_id          uuid REFERENCES material_order(id),
    warehouse_id      uuid NOT NULL REFERENCES warehouse(id),
    created_by        uuid NOT NULL REFERENCES app_user(id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    prices_checked_at timestamptz,               -- до сверки поставку нельзя оплатить
    prices_checked_by uuid REFERENCES app_user(id),
    cancelled_at      timestamptz,
    cancelled_by      uuid REFERENCES app_user(id),
    cancel_reason     text,
    UNIQUE (clinic_id, seq),
    CHECK ((prices_checked_at IS NULL) = (prices_checked_by IS NULL)),
    CHECK (num_nonnulls(cancelled_at, cancelled_by, nullif(btrim(cancel_reason), '')) IN (0, 3))
);
-- Поставщики начинают нумерацию накладных заново каждый год.
CREATE UNIQUE INDEX supply_invoice_uq ON supply (supplier_id, lower(invoice_no), extract(year FROM date)) WHERE cancelled_at IS NULL;
CREATE INDEX supply_order_idx ON supply (order_id);
CREATE TRIGGER supply_guard BEFORE UPDATE ON supply FOR EACH ROW
    EXECUTE FUNCTION document_guard('prices_checked_at', 'prices_checked_by', 'cancelled_at', 'cancelled_by', 'cancel_reason');
CREATE TRIGGER supply_no_delete BEFORE DELETE ON supply FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE supply_line (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    supply_id       uuid NOT NULL REFERENCES supply(id),
    position        smallint NOT NULL,
    material_id     uuid NOT NULL REFERENCES material(id),
    packs           integer NOT NULL CHECK (packs > 0),
    lot             text NOT NULL DEFAULT '',    -- серия; пусто — не указана
    expiry          date,                        -- годен до конца этого дня
    pack_price_kop  bigint NOT NULL CHECK (pack_price_kop >= 0),
    UNIQUE (supply_id, position)
);
CREATE INDEX supply_line_material_idx ON supply_line (material_id);

CREATE FUNCTION supply_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF to_jsonb(NEW) - 'pack_price_kop' IS DISTINCT FROM to_jsonb(OLD) - 'pack_price_kop' THEN
        RAISE EXCEPTION 'only the price of a supply line can be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER supply_line_guard BEFORE UPDATE ON supply_line FOR EACH ROW EXECUTE FUNCTION supply_line_guard();
CREATE TRIGGER supply_line_no_delete BEFORE DELETE ON supply_line FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE stock_batch (                       -- остаток строки поступления на одном складе
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    supply_line_id  uuid NOT NULL REFERENCES supply_line(id),
    warehouse_id    uuid NOT NULL REFERENCES warehouse(id),
    qty             integer NOT NULL,
    UNIQUE (supply_line_id, warehouse_id),
    CONSTRAINT stock_batch_qty CHECK (qty >= 0)
);
CREATE INDEX stock_batch_warehouse_idx ON stock_batch (warehouse_id) WHERE qty > 0;
CREATE TRIGGER stock_batch_no_delete BEFORE DELETE ON stock_batch FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Перемещения и списания (МАТ-04…06)
-- =====================================================================
CREATE TABLE stock_move (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    seq             integer NOT NULL,
    posting         bigint NOT NULL DEFAULT nextval('stock_posting_seq'),
    kind            text NOT NULL CHECK (kind IN ('transfer', 'writeoff')),
    date            date NOT NULL,
    from_id         uuid NOT NULL REFERENCES warehouse(id),
    to_id           uuid REFERENCES warehouse(id),
    reason          text,
    idempotency_key uuid NOT NULL,
    fingerprint     jsonb NOT NULL,
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    cancelled_at    timestamptz,
    cancelled_by    uuid REFERENCES app_user(id),
    cancel_reason   text,
    UNIQUE (clinic_id, seq),
    UNIQUE (clinic_id, idempotency_key),
    CHECK (CASE kind WHEN 'transfer' THEN to_id IS NOT NULL AND to_id <> from_id AND reason IS NULL
                     ELSE to_id IS NULL AND btrim(coalesce(reason, '')) <> '' END),
    CHECK (num_nonnulls(cancelled_at, cancelled_by, nullif(btrim(cancel_reason), '')) IN (0, 3))
);
CREATE INDEX stock_move_date_idx ON stock_move (clinic_id, date);
CREATE TRIGGER stock_move_guard BEFORE UPDATE ON stock_move FOR EACH ROW
    EXECUTE FUNCTION document_guard('cancelled_at', 'cancelled_by', 'cancel_reason');
CREATE TRIGGER stock_move_no_delete BEFORE DELETE ON stock_move FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE stock_move_lot (                    -- из каких партий взято
    move_id      uuid NOT NULL REFERENCES stock_move(id),
    batch_id     uuid NOT NULL REFERENCES stock_batch(id),
    position     smallint NOT NULL,
    to_batch_id  uuid REFERENCES stock_batch(id),
    qty          integer NOT NULL CHECK (qty > 0),
    PRIMARY KEY (move_id, batch_id)
);
CREATE TRIGGER stock_move_lot_no_change BEFORE UPDATE OR DELETE ON stock_move_lot FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Инвентаризация (МАТ-07)
-- =====================================================================
CREATE TABLE inventory (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    seq             integer NOT NULL,
    posting         bigint,                      -- заполняется при проведении: тогда меняются остатки
    date            date NOT NULL,
    warehouse_id    uuid NOT NULL REFERENCES warehouse(id),
    status          text NOT NULL CHECK (status IN ('review', 'applied', 'rejected')),
    reason          text,
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    decided_by      uuid REFERENCES app_user(id),
    decided_at      timestamptz,
    UNIQUE (clinic_id, seq),
    CHECK ((status = 'applied') = (posting IS NOT NULL)),
    CHECK ((status = 'review') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
    CHECK (status <> 'rejected' OR btrim(coalesce(reason, '')) <> '')
);
CREATE UNIQUE INDEX inventory_one_review ON inventory (warehouse_id) WHERE status = 'review';
CREATE FUNCTION inventory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status <> 'review' THEN
        RAISE EXCEPTION 'inventory is already decided' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_guard BEFORE UPDATE ON inventory FOR EACH ROW EXECUTE FUNCTION inventory_guard();
CREATE TRIGGER inventory_no_delete BEFORE DELETE ON inventory FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE inventory_line (
    inventory_id  uuid NOT NULL REFERENCES inventory(id),
    batch_id      uuid NOT NULL REFERENCES stock_batch(id),
    position      smallint NOT NULL,
    expected_qty  integer NOT NULL CHECK (expected_qty > 0),
    counted_qty   integer NOT NULL CHECK (counted_qty >= 0),
    PRIMARY KEY (inventory_id, batch_id)
);
CREATE TRIGGER inventory_line_no_change BEFORE UPDATE OR DELETE ON inventory_line FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Деньги клиники (ФИН-01…05)
-- =====================================================================
CREATE TABLE fin_account (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    name        text NOT NULL CHECK (btrim(name) <> ''),
    -- till — касса ресепшена, сюда приходят наличные пациентов; transit — карты и СБП до зачисления банком
    kind        text NOT NULL CHECK (kind IN ('till', 'cash', 'transit', 'bank')),
    sort_order  smallint NOT NULL DEFAULT 100,
    UNIQUE (clinic_id, name)
);
CREATE UNIQUE INDEX fin_account_takings_uq ON fin_account (clinic_id, kind) WHERE kind IN ('till', 'transit');

CREATE TABLE fin_operation (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    seq             integer NOT NULL,
    kind            text NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
    date            date NOT NULL,
    account_id      uuid NOT NULL REFERENCES fin_account(id),
    to_account_id   uuid REFERENCES fin_account(id),
    amount_kop      bigint NOT NULL CHECK (amount_kop > 0),
    category        text,
    counterparty    text,
    comment         text,
    supplier_id     uuid REFERENCES supplier(id),
    supply_id       uuid REFERENCES supply(id),          -- пусто при статье «Материалы» — это предоплата
    transfer_id     uuid REFERENCES fin_operation(id),   -- комиссия банка: отменяется вместе с перемещением
    idempotency_key uuid,
    fingerprint     jsonb,
    created_by      uuid NOT NULL REFERENCES app_user(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    cancelled_at    timestamptz,
    cancelled_by    uuid REFERENCES app_user(id),
    cancel_reason   text,
    UNIQUE (clinic_id, seq),
    UNIQUE (clinic_id, idempotency_key),
    CONSTRAINT fin_operation_transfer CHECK ((kind = 'transfer') = (to_account_id IS NOT NULL) AND to_account_id IS DISTINCT FROM account_id),
    CONSTRAINT fin_operation_category CHECK ((kind = 'transfer') = (category IS NULL)),
    CONSTRAINT fin_operation_materials CHECK ((supplier_id IS NOT NULL) = (kind = 'expense' AND category = 'Материалы')
        AND (supply_id IS NULL OR supplier_id IS NOT NULL)),
    CONSTRAINT fin_operation_fee CHECK (transfer_id IS NULL OR (kind = 'expense' AND category = 'Комиссия банка')),
    -- Ключ есть у всего, что провёл человек; комиссию система добавляет сама.
    CONSTRAINT fin_operation_key CHECK ((transfer_id IS NULL) = (idempotency_key IS NOT NULL) AND (idempotency_key IS NULL) = (fingerprint IS NULL)),
    CHECK (num_nonnulls(cancelled_at, cancelled_by, nullif(btrim(cancel_reason), '')) IN (0, 3))
);
CREATE INDEX fin_operation_date_idx ON fin_operation (clinic_id, date);
CREATE INDEX fin_operation_supply_idx ON fin_operation (supply_id) WHERE supply_id IS NOT NULL;
CREATE INDEX fin_operation_transfer_idx ON fin_operation (transfer_id) WHERE transfer_id IS NOT NULL;
CREATE TRIGGER fin_operation_guard BEFORE UPDATE ON fin_operation FOR EACH ROW
    EXECUTE FUNCTION document_guard('cancelled_at', 'cancelled_by', 'cancel_reason');
CREATE TRIGGER fin_operation_no_delete BEFORE DELETE ON fin_operation FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ФИН-06: последний рубеж. В закрытом периоде операция не появляется и не отменяется.
CREATE FUNCTION fin_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    b books;
BEGIN
    SELECT * INTO b FROM books WHERE clinic_id = NEW.clinic_id FOR SHARE;
    IF b IS NULL OR NEW.date < b.start_date OR NEW.date <= b.closed_through THEN
        RAISE EXCEPTION 'finance period is closed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER fin_period_guard BEFORE INSERT OR UPDATE ON fin_operation FOR EACH ROW EXECUTE FUNCTION fin_period_guard();

-- ФИН-07: какая часть предоплаты закрыла какую поставку. Снятый зачёт остаётся в истории.
CREATE TABLE prepayment_offset (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operation_id  uuid NOT NULL REFERENCES fin_operation(id),
    supply_id     uuid NOT NULL REFERENCES supply(id),
    amount_kop    bigint NOT NULL CHECK (amount_kop > 0),
    created_by    uuid NOT NULL REFERENCES app_user(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    released_by   uuid REFERENCES app_user(id),
    released_at   timestamptz,
    CHECK ((released_at IS NULL) = (released_by IS NULL))
);
CREATE UNIQUE INDEX prepayment_offset_live ON prepayment_offset (operation_id, supply_id) WHERE released_at IS NULL;
CREATE INDEX prepayment_offset_supply_idx ON prepayment_offset (supply_id) WHERE released_at IS NULL;
CREATE TRIGGER prepayment_offset_no_delete BEFORE DELETE ON prepayment_offset FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Счета и склады клиники. Повторный вызов ничего не портит: новому кабинету добавится склад.
-- =====================================================================
CREATE FUNCTION open_books(target uuid) RETURNS void LANGUAGE sql AS $$
    INSERT INTO books (clinic_id, start_date)
    SELECT id, date_trunc('month', now() AT TIME ZONE timezone)::date FROM clinic WHERE id = target
    ON CONFLICT DO NOTHING;

    INSERT INTO fin_account (clinic_id, name, kind, sort_order) VALUES
        (target, 'Касса ресепшена', 'till', 1), (target, 'Сейф', 'cash', 2),
        (target, 'Карты и СБП в пути', 'transit', 3), (target, 'Расчётный счёт', 'bank', 4)
    ON CONFLICT DO NOTHING;

    INSERT INTO warehouse (clinic_id, name, sort_order) VALUES (target, 'Основной склад', 0) ON CONFLICT DO NOTHING;
    INSERT INTO warehouse (clinic_id, name, sort_order)
    SELECT clinic_id, name, 1 + sort_order FROM room WHERE clinic_id = target AND is_active ORDER BY sort_order
    ON CONFLICT DO NOTHING;
$$;
SELECT open_books(id) FROM clinic;
-- На стенде оплаты уже могли пройти до этой миграции: учёт начинается не позже первой из них.
UPDATE books b SET start_date = p.first
  FROM (SELECT p.clinic_id, date_trunc('month', min(p.created_at) AT TIME ZONE c.timezone)::date AS first
          FROM payment p JOIN clinic c ON c.id = p.clinic_id GROUP BY p.clinic_id, c.timezone) p
 WHERE p.clinic_id = b.clinic_id AND p.first < b.start_date;
