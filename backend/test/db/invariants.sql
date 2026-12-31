-- Проверка инвариантов схемы на живом PostgreSQL. Запуск: psql -v ON_ERROR_STOP=1 -f invariants.sql
-- Каждый блок обязан либо пройти, либо поймать ожидаемую ошибку.
BEGIN;

INSERT INTO clinic (id, name, legal_name, inn, address)
VALUES ('00000000-0000-0000-0000-0000000000c1', 'Тест', 'ООО Тест', '7700000000', 'Москва');
INSERT INTO room (id, clinic_id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', '1', 'Кабинет 1'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1', '2', 'Кабинет 2');
INSERT INTO employee (id, clinic_id, last_name, first_name, position, is_doctor) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'Иванов', 'Иван', 'doctor', true),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000c1', 'Петров', 'Пётр', 'doctor', true);
INSERT INTO patient (id, clinic_id, last_name, first_name, birth_date, phone) VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', 'Сидорова', 'Анна', '1990-01-01', '+79990000001'),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', 'Смирнов', 'Олег', '1985-05-05', '+79990000002');

INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1',
   '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1',
   '[2027-02-08 10:00+03, 2027-02-08 11:00+03)');

-- 1. РАС-04: тот же кабинет, пересекающееся время — должно упасть
DO $$ BEGIN
  INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
     '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1',
     '[2027-02-08 10:45+03, 2027-02-08 11:15+03)');
  RAISE EXCEPTION 'FAIL: room overlap accepted';
EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 1: room overlap rejected';
END $$;

-- 2. РАС-04: тот же врач в другом кабинете — должно упасть
DO $$ BEGIN
  INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
     '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2',
     '[2027-02-08 10:30+03, 2027-02-08 10:45+03)');
  RAISE EXCEPTION 'FAIL: doctor overlap accepted';
EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 2: doctor overlap rejected';
END $$;

-- 3. Смежный слот (конец = начало) — разрешён
INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
   '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1',
   '[2027-02-08 11:00+03, 2027-02-08 11:30+03)');
DO $$ BEGIN RAISE NOTICE 'OK 3: adjacent slot accepted'; END $$;

-- 4. Отменённая запись освобождает слот
UPDATE appointment SET status = 'cancelled', cancelled_at = now(), cancel_reason_id = (SELECT id FROM cancel_reason WHERE code = 'other')
 WHERE period = '[2027-02-08 10:00+03, 2027-02-08 11:00+03)';
INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
   '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1',
   '[2027-02-08 10:00+03, 2027-02-08 10:30+03)');
DO $$ BEGIN RAISE NOTICE 'OK 4: cancelled slot is reusable'; END $$;

-- 5. АДМ-03: журнал действий нельзя изменить
INSERT INTO audit_log (action, entity) VALUES ('view', 'patient');
DO $$ BEGIN
  UPDATE audit_log SET action = 'x';
  RAISE EXCEPTION 'FAIL: audit_log updated';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
  RAISE NOTICE 'OK 5: audit_log is append-only';
END $$;

-- 6. НФ-12: пациента нельзя удалить физически
DO $$ BEGIN
  DELETE FROM patient WHERE id = '00000000-0000-0000-0000-0000000000e1';
  RAISE EXCEPTION 'FAIL: patient deleted';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
  RAISE NOTICE 'OK 6: patient physical delete forbidden';
END $$;

-- 7. ПЛН-05: у пациента может быть несколько незавершённых лечений; название обязательно
INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id, title) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', 'Лечение 26');
INSERT INTO treatment_plan (id, clinic_id, patient_id, doctor_id, title) VALUES
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d2', 'Протезирование 16');
DO $$ BEGIN
  INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id, title) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', '  ');
  RAISE EXCEPTION 'FAIL: plan without title accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 7: several active plans, title required';
END $$;

-- 8. ПАЦ-02: триграммный поиск использует индекс-выражение
DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM patient WHERE search_text LIKE '%сидор%' AND deleted_at IS NULL;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL: search returned %', n; END IF;
  RAISE NOTICE 'OK 8: patient search by part of name';
END $$;

-- 9. Составные услуги: состав без цены, пустой строки быть не может, снимок в плане независим от прейскуранта
INSERT INTO service_category (id, clinic_id, name) VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000c1', 'Кариес');
INSERT INTO service (id, clinic_id, category_id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'К-005', 'Лечение кариеса «под ключ»');
INSERT INTO service_component (service_id, position, name) VALUES
  ('00000000-0000-0000-0000-0000000000f2', 1, 'Анестезия'),
  ('00000000-0000-0000-0000-0000000000f2', 2, 'Пломба');
DO $$ BEGIN
  INSERT INTO service_component (service_id, position, name) VALUES ('00000000-0000-0000-0000-0000000000f2', 3, '  ');
  RAISE EXCEPTION 'FAIL: empty component accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 9a: empty component rejected';
END $$;
DO $$ DECLARE plan uuid; stage uuid; inc text[]; BEGIN
  SELECT id INTO plan FROM treatment_plan WHERE patient_id = '00000000-0000-0000-0000-0000000000e1' AND title = 'Лечение 26';
  INSERT INTO treatment_plan_stage (plan_id, position, title) VALUES (plan, 99, 'Этап') RETURNING id INTO stage;
  INSERT INTO treatment_plan_item (plan_id, stage_id, service_id, code, name, ids_kind, is_consultation, teeth, unit_price_kop, includes)
    SELECT plan, stage, '00000000-0000-0000-0000-0000000000f2', 'К-005', 'Лечение кариеса', 'therapy', false, '{26}', 550000, array_agg(name ORDER BY position)
    FROM service_component WHERE service_id = '00000000-0000-0000-0000-0000000000f2';
  UPDATE service_component SET name = 'Изменено в прейскуранте' WHERE position = 1;
  SELECT includes INTO inc FROM treatment_plan_item WHERE stage_id = stage;
  IF inc <> ARRAY['Анестезия', 'Пломба'] THEN RAISE EXCEPTION 'FAIL: plan snapshot changed: %', inc; END IF;
  RAISE NOTICE 'OK 9b: plan item keeps composition snapshot';
END $$;

-- 10. ПЛН-05: приём только по плану того же пациента. Шесть способов обхода из ревью архитектора 21.12 (п. 2.1)
INSERT INTO app_user (id, employee_id, login, password_hash) VALUES
  ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000d2', 'doc-test', 'x');
INSERT INTO appointment (id, clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000a8', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1',
   '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2', '[2027-02-10 10:00+03, 2027-02-10 11:00+03)'),
  ('00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
   '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a2', '[2027-02-09 10:00+03, 2027-02-09 11:00+03)');
INSERT INTO service (id, clinic_id, category_id, code, name, is_consultation) VALUES
  ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'К-001', 'Консультация', true);
-- b1 — лечение приёма a8, b2 — второе лечение того же пациента, b3 — план другого пациента
INSERT INTO treatment_plan (id, clinic_id, patient_id, doctor_id, title) VALUES
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', 'План приёма'),
  ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d2', 'Чужой план');
INSERT INTO treatment_plan_stage (id, plan_id, position, title)
  SELECT replace(id::text, '0000000000b', '0000000005b')::uuid, id, 1, 'Этап 1' FROM treatment_plan WHERE id::text LIKE '%0000000000b_';
INSERT INTO treatment_plan_item (id, plan_id, stage_id, service_id, code, name, ids_kind, is_consultation, unit_price_kop)
  SELECT x.id::uuid, p.id, replace(p.id::text, '0000000000b', '0000000005b')::uuid, s.id, s.code, s.name, 'therapy', s.is_consultation, 100
    FROM (VALUES ('00000000-0000-0000-0000-000000000611', 'b1', 'f2'), ('00000000-0000-0000-0000-000000000612', 'b1', 'f2'),
                 ('00000000-0000-0000-0000-000000000621', 'b2', 'f2'),
                 ('00000000-0000-0000-0000-000000000631', 'b3', 'f2'), ('00000000-0000-0000-0000-000000000633', 'b3', 'f3')) x (id, plan, svc)
    JOIN treatment_plan p ON p.id::text LIKE '%0' || x.plan JOIN service s ON s.id::text LIKE '%0' || x.svc;

-- Команда обязана упасть с указанным кодом ошибки.
CREATE FUNCTION pg_temp.must_fail(label text, state text, cmd text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE cmd;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> state THEN RAISE EXCEPTION 'FAIL %: % %', label, SQLSTATE, SQLERRM; END IF;
    RAISE NOTICE 'OK %', label;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL %: accepted', label;
END $$;
CREATE FUNCTION pg_temp.id(suffix text) RETURNS uuid LANGUAGE sql AS $$ SELECT (left('00000000-0000-0000-0000-000000000000', 36 - length(suffix)) || suffix)::uuid $$;
CREATE FUNCTION pg_temp.start_visit(visit text, patient text, plan text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO encounter (id, clinic_id, appointment_id, patient_id, doctor_id, plan_id)
    VALUES (pg_temp.id('7' || visit), pg_temp.id('c1'), pg_temp.id(visit), pg_temp.id(patient), pg_temp.id('d1'), pg_temp.id(plan)) RETURNING id $$;
CREATE FUNCTION pg_temp.render(visit text, patient text, plan text, item text, svc text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO rendered_service (clinic_id, encounter_id, patient_id, doctor_id, plan_id, plan_item_id, service_id, unit_price_kop)
    VALUES (pg_temp.id('c1'), pg_temp.id('7' || visit), pg_temp.id(patient), pg_temp.id('d1'), pg_temp.id(plan), pg_temp.id(item), pg_temp.id(svc), 100) RETURNING id $$;

\o /dev/null
SELECT pg_temp.must_fail('10a: encounter requires plan', '23502', $q$ SELECT pg_temp.start_visit('a8', 'e1', NULL) $q$);
SELECT pg_temp.must_fail('10b: plan of another patient', '23503', $q$ SELECT pg_temp.start_visit('a8', 'e1', 'b3') $q$);
SELECT pg_temp.must_fail('10c: visit of another patient', '23503', $q$ SELECT pg_temp.start_visit('a9', 'e1', 'b1') $q$);
SELECT pg_temp.must_fail('10d: visit cannot refer to a plan of another patient', '23503', $q$ UPDATE appointment SET plan_id = pg_temp.id('b3') WHERE id = pg_temp.id('a8') $q$);
SAVEPOINT closed_plan;
UPDATE treatment_plan SET status = 'cancelled' WHERE id = pg_temp.id('b1');
SELECT pg_temp.must_fail('10e: closed plan', '23514', $q$ SELECT pg_temp.start_visit('a8', 'e1', 'b1') $q$);
ROLLBACK TO closed_plan;
SELECT pg_temp.start_visit('a8', 'e1', 'b1');
SELECT pg_temp.must_fail('10f: plan with an open encounter cannot be closed', '23514', $q$ UPDATE treatment_plan SET status = 'completed' WHERE id = pg_temp.id('b1') $q$);
SELECT pg_temp.must_fail('10g: encounter cannot move to another plan', '23514', $q$ UPDATE encounter SET plan_id = pg_temp.id('b2') WHERE id = pg_temp.id('7a8') $q$);
SELECT pg_temp.must_fail('10h: emergency cannot be added later', '23514', $q$ UPDATE encounter SET emergency_reason = 'Задним числом' WHERE id = pg_temp.id('7a8') $q$);
SELECT pg_temp.must_fail('10i: plan cannot move to another patient', '23503', $q$ UPDATE treatment_plan SET patient_id = pg_temp.id('e2') WHERE id = pg_temp.id('b1') $q$);
INSERT INTO treatment_plan_revision (plan_id, revision, content, total_kop, recorded_by) VALUES (pg_temp.id('b2'), 1, '{}', 100, pg_temp.id('e9'));
UPDATE treatment_plan_item SET agreed_revision = 1 WHERE id = pg_temp.id('621');
SELECT pg_temp.must_fail('10j: item of another plan', '23503', $q$ SELECT pg_temp.render('a8', 'e1', 'b1', '621', 'f2') $q$);
SELECT pg_temp.must_fail('10k: item and plan of another treatment', '23503', $q$ SELECT pg_temp.render('a8', 'e1', 'b2', '621', 'f2') $q$);
SELECT pg_temp.must_fail('10l: chart of another patient', '23503', $q$ INSERT INTO dental_chart (patient_id, plan_id, created_by) VALUES (pg_temp.id('e2'), pg_temp.id('b1'), pg_temp.id('e9')) $q$);

-- 11. ПЛН-06: оказать можно только подписанную позицию и один раз. Подписанная смета неизменна (ревью, п. 2.2)
SELECT pg_temp.must_fail('11a: unsigned item', '23514', $q$ SELECT pg_temp.render('a8', 'e1', 'b1', '611', 'f2') $q$);
SELECT pg_temp.must_fail('11b: signature without a stored estimate', '23503', $q$ UPDATE treatment_plan_item SET agreed_revision = 1 WHERE id = pg_temp.id('611') $q$);
INSERT INTO treatment_plan_revision (plan_id, revision, content, total_kop, recorded_by) VALUES (pg_temp.id('b1'), 1, '{}', 100, pg_temp.id('e9'));
UPDATE treatment_plan_item SET agreed_revision = 1 WHERE id = pg_temp.id('611');
SELECT pg_temp.must_fail('11c: another service under a plan item', '23503', $q$ SELECT pg_temp.render('a8', 'e1', 'b1', '611', 'f3') $q$);
SELECT pg_temp.render('a8', 'e1', 'b1', '611', 'f2');
DO $$ BEGIN RAISE NOTICE 'OK 11d: signed item rendered'; END $$;
SELECT pg_temp.must_fail('11e: item rendered twice', '23505', $q$ SELECT pg_temp.render('a8', 'e1', 'b1', '611', 'f2') $q$);
SELECT pg_temp.must_fail('11f: rendered service moved to an unsigned item', '23514', $q$ UPDATE rendered_service SET plan_item_id = pg_temp.id('612') WHERE plan_item_id = pg_temp.id('611') $q$);
SELECT pg_temp.must_fail('11g: price of a plan item', '23514', $q$ UPDATE treatment_plan_item SET unit_price_kop = 1 WHERE id = pg_temp.id('612') $q$);
SELECT pg_temp.must_fail('11h: signature removed', '23514', $q$ UPDATE treatment_plan_item SET agreed_revision = NULL WHERE id = pg_temp.id('611') $q$);
SELECT pg_temp.must_fail('11i: plan item deleted', 'P0001', $q$ DELETE FROM treatment_plan_item WHERE id = pg_temp.id('612') $q$);
SELECT pg_temp.must_fail('11j: signed estimate changed', 'P0001', $q$ UPDATE treatment_plan_revision SET total_kop = 1 $q$);
SELECT pg_temp.must_fail('11k: signed estimate deleted', 'P0001', $q$ DELETE FROM treatment_plan_revision $q$);

-- 12. ПЛН-07: «без лечения» — только консультация, она проходит без подписи плана
SELECT pg_temp.start_visit('a9', 'e2', 'b3');
INSERT INTO treatment_plan_revision (plan_id, revision, content, total_kop, recorded_by) VALUES (pg_temp.id('b3'), 1, '{}', 100, pg_temp.id('e9'));
UPDATE treatment_plan_item SET agreed_revision = 1 WHERE id = pg_temp.id('631');
UPDATE encounter SET treatment_declined_at = now(), treatment_declined_by = pg_temp.id('e9') WHERE id = pg_temp.id('7a9');
SELECT pg_temp.must_fail('12a: treatment after decline, even signed', '23514', $q$ SELECT pg_temp.render('a9', 'e2', 'b3', '631', 'f2') $q$);
SELECT pg_temp.render('a9', 'e2', 'b3', '633', 'f3');
DO $$ BEGIN RAISE NOTICE 'OK 12b: consultation without signature when treatment declined'; END $$;
SELECT pg_temp.must_fail('12c: decline withdrawn', '23514', $q$ UPDATE encounter SET treatment_declined_at = NULL, treatment_declined_by = NULL WHERE id = pg_temp.id('7a9') $q$);

\o
-- 18. КСС: деньги неизменны, оплатить больше цены, вернуть больше принятого и зачесть чужой аванс нельзя
INSERT INTO room (id, clinic_id, code, name) VALUES (pg_temp.id('c51'), pg_temp.id('c1'), 'к1', 'Касса 1'), (pg_temp.id('c52'), pg_temp.id('c1'), 'к2', 'Касса 2');
INSERT INTO cash_register (id, clinic_id, room_id) VALUES (pg_temp.id('ca1'), pg_temp.id('c1'), pg_temp.id('c51')), (pg_temp.id('ca2'), pg_temp.id('c1'), pg_temp.id('c52'));
INSERT INTO cash_shift (id, clinic_id, register_id, number, opened_by) VALUES (pg_temp.id('5f'), pg_temp.id('c1'), pg_temp.id('ca1'), 1, pg_temp.id('e9'));
CREATE FUNCTION pg_temp.pay(p text, k text, patient text, kop bigint, m text DEFAULT 'cash', of text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO payment (id, clinic_id, patient_id, cash_shift_id, kind, amount_kop, refund_of, comment, created_by, idempotency_key, fingerprint)
    VALUES (pg_temp.id(p), pg_temp.id('c1'), pg_temp.id(patient), pg_temp.id('5f'), k, kop, pg_temp.id(of), 'x', pg_temp.id('e9'), pg_temp.id(p), '{}');
  INSERT INTO payment_tender (payment_id, method, amount_kop) VALUES (pg_temp.id(p), m, kop) $$;
CREATE FUNCTION pg_temp.allot(p text, item text, kop bigint) RETURNS void LANGUAGE sql AS $$
  INSERT INTO payment_allocation (payment_id, rendered_service_id, amount_kop) SELECT pg_temp.id(p), id, kop FROM rendered_service WHERE plan_item_id = pg_temp.id(item) $$;
\o /dev/null
SELECT pg_temp.pay('8a1', 'payment', 'e1', 60);
SELECT pg_temp.allot('8a1', '611', 60);
SELECT pg_temp.must_fail('18a: second open shift on one register', '23505', $q$ INSERT INTO cash_shift (clinic_id, register_id, number, opened_by) VALUES (pg_temp.id('c1'), pg_temp.id('ca1'), 2, pg_temp.id('e9')) $q$);
INSERT INTO cash_shift (clinic_id, register_id, number, opened_by) VALUES (pg_temp.id('c1'), pg_temp.id('ca2'), 2, pg_temp.id('e9'));
SELECT pg_temp.must_fail('18b: same idempotency key', '23505', $q$ INSERT INTO payment (clinic_id, patient_id, cash_shift_id, kind, amount_kop, created_by, idempotency_key, fingerprint)
  VALUES (pg_temp.id('c1'), pg_temp.id('e1'), pg_temp.id('5f'), 'payment', 60, pg_temp.id('e9'), pg_temp.id('8a1'), '{}') $q$);
SELECT pg_temp.pay('8a2', 'payment', 'e1', 60);
SELECT pg_temp.must_fail('18c: paid more than the price', '23514', $q$ SELECT pg_temp.allot('8a2', '611', 60) $q$);
SELECT pg_temp.must_fail('18d: payment of another patient', '23514', $q$ SELECT pg_temp.allot('8a2', '633', 60) $q$);
SELECT pg_temp.must_fail('18e: discount below the paid amount', '23514', $q$ UPDATE rendered_service SET discount_kop = 50, discount_by = pg_temp.id('e9'), discount_comment = 'x' WHERE plan_item_id = pg_temp.id('611') $q$);
SELECT pg_temp.pay('8a3', 'refund', 'e1', 70, 'cash', '8a1');
SELECT pg_temp.must_fail('18f: refund above the paid amount', '23514', $q$ SELECT pg_temp.allot('8a3', '611', 70) $q$);
SELECT pg_temp.must_fail('18g: advance that was never paid', '23514', $q$ SELECT pg_temp.pay('8a4', 'payment', 'e1', 10, 'advance') $q$);
SELECT pg_temp.must_fail('18h: payment changed', 'P0001', $q$ UPDATE payment SET amount_kop = 1 $q$);
SELECT pg_temp.must_fail('18i: allocation deleted', 'P0001', $q$ DELETE FROM payment_allocation $q$);

\o
-- 13. АДМ-03: цепочка хэшей журнала. Подмена строки в обход триггеров видна при проверке.
INSERT INTO audit_log (action, entity, summary) VALUES ('update', 'employee', 'раз'), ('update', 'employee', 'два');
DO $$ BEGIN
  IF (SELECT count(*) FROM audit_log WHERE hash IS NULL) > 0 THEN RAISE EXCEPTION 'FAIL: audit row without hash'; END IF;
  IF audit_log_first_broken() IS NOT NULL THEN RAISE EXCEPTION 'FAIL: intact audit chain reported broken'; END IF;
  RAISE NOTICE 'OK 13a: audit chain is intact';
END $$;
ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update;
UPDATE audit_log SET summary = 'подмена' WHERE summary = 'раз';
ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update;
DO $$ BEGIN
  IF audit_log_first_broken() IS NULL THEN RAISE EXCEPTION 'FAIL: tampered audit row not detected'; END IF;
  RAISE NOTICE 'OK 13b: tampered audit row detected';
END $$;

-- 14. СОТ-02: врач — это должность, признак и должность не расходятся
DO $$ BEGIN
  UPDATE employee SET position = 'admin' WHERE id = '00000000-0000-0000-0000-0000000000d1';
  RAISE EXCEPTION 'FAIL: doctor flag and position diverged';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 14: doctor flag matches position';
END $$;

-- 15. ГРФ: план и причины неизменны, возврата в черновик нет, два врача не стоят в одном кабинете
DO $$
DECLARE
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  d1 uuid := '00000000-0000-0000-0000-0000000000d1';
  d2 uuid := '00000000-0000-0000-0000-0000000000d2';
  r1 uuid := '00000000-0000-0000-0000-0000000000a1';
BEGIN
  INSERT INTO roster_month (clinic_id, month) VALUES (c, '2027-02-01');
  INSERT INTO roster_entry (clinic_id, month, layer, employee_id, date, kind, position, from_min, to_min, room_id)
    SELECT c, '2027-02-01', l, d1, '2027-02-08', 'work', 'doctor', 540, 900, r1 FROM unnest(ARRAY['current', 'plan']) l;
  BEGIN
    INSERT INTO roster_entry (clinic_id, month, layer, employee_id, date, kind, position, from_min, to_min, room_id)
      VALUES (c, '2027-02-01', 'current', d2, '2027-02-08', 'work', 'doctor', 840, 960, r1);
    RAISE EXCEPTION 'FAIL: two doctors in one room';
  EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 15a: room is taken by one doctor'; END;
  BEGIN
    INSERT INTO roster_entry (clinic_id, month, layer, employee_id, date, kind) VALUES (c, '2027-02-01', 'current', d1, '2027-02-08', 'sick');
    RAISE EXCEPTION 'FAIL: work and absence on the same day';
  EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 15b: absence takes the whole day'; END;
  UPDATE roster_month SET status = 'approved', approved_at = now(), approved_by = d1 WHERE clinic_id = c;
  BEGIN
    UPDATE roster_month SET status = 'draft', approved_at = NULL, approved_by = NULL WHERE clinic_id = c;
    RAISE EXCEPTION 'FAIL: approved roster returned to draft';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 15c: no way back to draft'; END;
  BEGIN
    DELETE FROM roster_entry WHERE layer = 'plan';
    RAISE EXCEPTION 'FAIL: plan deleted';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 15d: plan is immutable'; END;
  BEGIN
    INSERT INTO roster_correction (clinic_id, month, employee_id, date, after, reason, created_by) VALUES (c, '2027-02-01', d1, '2027-02-09', '{"kind":"sick"}', 'Другое', d1);
    RAISE EXCEPTION 'FAIL: reason "other" without comment';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 15e: other reason needs a comment'; END;
END $$;

-- 16. ПРС: незаполненная услуга не включается, прошедшая цена не меняется
DO $$ DECLARE svc uuid := '00000000-0000-0000-0000-0000000000f2'; BEGIN
  BEGIN
    UPDATE service SET is_active = true WHERE id = svc;
    RAISE EXCEPTION 'FAIL: incomplete service activated';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 16a: incomplete service stays a draft';
  END;
  INSERT INTO service_price (service_id, price_kop, valid_from) VALUES (svc, 100, current_date - 10), (svc, 200, current_date + 10);
  UPDATE service_price SET price_kop = 250 WHERE service_id = svc AND valid_from = current_date + 10;
  DELETE FROM service_price WHERE service_id = svc AND valid_from = current_date + 10;
  RAISE NOTICE 'OK 16b: scheduled price can be corrected and cancelled';
  BEGIN
    UPDATE service_price SET price_kop = 1 WHERE service_id = svc;
    RAISE EXCEPTION 'FAIL: price history rewritten';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 16c: price history is immutable';
  END;
  BEGIN
    DELETE FROM service_price WHERE service_id = svc;
    RAISE EXCEPTION 'FAIL: price in force deleted';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 16d: price in force cannot be deleted';
  END;
END $$;

-- 17. РАС-05, РАС-06, РАС-09: отметки визита согласованы со статусом, визиты и лист ожидания не удаляются
DO $$
DECLARE
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  p1 uuid := '00000000-0000-0000-0000-0000000000e1';
  v uuid;
  w uuid;
  u uuid;
  sp uuid := (SELECT id FROM specialty LIMIT 1);
BEGIN
  INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
    (c, p1, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '[2027-02-20 10:00+03, 2027-02-20 11:00+03)')
    RETURNING id INTO v;
  BEGIN
    UPDATE appointment SET status = 'cancelled', cancelled_at = now() WHERE id = v;
    RAISE EXCEPTION 'FAIL: cancelled without a reason';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17a: cancellation needs a reason'; END;
  BEGIN
    UPDATE appointment SET status = 'confirmed' WHERE id = v;
    RAISE EXCEPTION 'FAIL: confirmed without a time';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17b: confirmation keeps its time'; END;
  BEGIN
    DELETE FROM appointment WHERE id = v;
    RAISE EXCEPTION 'FAIL: appointment deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 17c: appointment cannot be deleted';
  END;
  INSERT INTO app_user (employee_id, login, password_hash) VALUES ('00000000-0000-0000-0000-0000000000d1', 'inv17', 'x') RETURNING id INTO u;
  INSERT INTO waitlist_entry (clinic_id, patient_id, specialty_id, wanted_on, created_by) VALUES (c, p1, sp, '2027-02-08', u) RETURNING id INTO w;
  BEGIN
    UPDATE waitlist_entry SET status = 'removed', removed_by = u, removed_at = now() WHERE id = w;
    RAISE EXCEPTION 'FAIL: removed from the waitlist without a reason';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17d: removal needs a reason'; END;
  BEGIN
    UPDATE waitlist_entry SET remove_comment = 'x' WHERE id = w;
    RAISE EXCEPTION 'FAIL: removal comment on a waiting entry';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17d2: removal details only on a removed entry'; END;
  BEGIN
    UPDATE waitlist_entry SET status = 'booked' WHERE id = w;
    RAISE EXCEPTION 'FAIL: booked without an appointment';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17e: booked entry points to its appointment'; END;
  BEGIN
    DELETE FROM waitlist_entry WHERE id = w;
    RAISE EXCEPTION 'FAIL: waitlist entry deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 17f: waitlist entry cannot be deleted';
  END;
  BEGIN
    UPDATE booking_script SET text = 'x';
    RAISE EXCEPTION 'FAIL: script rewritten';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 17g: script versions are immutable';
  END;
END $$;

-- 18. Экраны в холле: приглашение только у пришедшего, отключённое устройство без токена
DO $$
DECLARE c uuid; u uuid; d uuid;
BEGIN
  SELECT id INTO c FROM clinic LIMIT 1;
  INSERT INTO app_user (employee_id, login, password_hash) SELECT id, 'inv18', 'x' FROM employee e WHERE NOT EXISTS (SELECT 1 FROM app_user a WHERE a.employee_id = e.id) LIMIT 1 RETURNING id INTO u;
  IF u IS NULL THEN SELECT id INTO u FROM app_user LIMIT 1; END IF;
  BEGIN
    UPDATE appointment SET called_at = now(), called_seq = 1 WHERE status = 'booked';
    IF FOUND THEN RAISE EXCEPTION 'FAIL: invited before arrival'; END IF;
    RAISE EXCEPTION 'FAIL: no booked appointment to check';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 18a: only an arrived patient is invited'; END;
  INSERT INTO device (clinic_id, kind, name, created_by, token_hash, connected_at, last_seen_at) VALUES (c, 'board', 'tv', u, 'x', now(), now()) RETURNING id INTO d;
  BEGIN
    UPDATE device SET revoked_at = now(), revoked_by = u WHERE id = d;
    RAISE EXCEPTION 'FAIL: revoked device keeps its token';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 18b: revoked device loses its token'; END;
  BEGIN
    DELETE FROM device WHERE id = d;
    RAISE EXCEPTION 'FAIL: device deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 18c: device cannot be deleted';
  END;
END $$;

-- 19. Инвентаризация: один черновик на склад, проведённый документ и его строки неизменны
DO $$
DECLARE c uuid; e uuid; u uuid; w uuid; i uuid;
BEGIN
  SELECT id INTO c FROM clinic LIMIT 1;
  SELECT a.id, a.employee_id INTO u, e FROM app_user a LIMIT 1;
  INSERT INTO warehouse (clinic_id, name) VALUES (c, 'inv19') RETURNING id INTO w;
  INSERT INTO inventory (clinic_id, seq, date, warehouse_id, status, responsible_id, created_by) VALUES (c, 9019, current_date, w, 'draft', e, u) RETURNING id INTO i;
  BEGIN
    INSERT INTO inventory (clinic_id, seq, date, warehouse_id, status, responsible_id, created_by) VALUES (c, 9020, current_date, w, 'draft', e, u);
    RAISE EXCEPTION 'FAIL: two drafts for one warehouse';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'OK 19a: one draft per warehouse'; END;
  BEGIN
    UPDATE inventory SET status = 'cancelled', decided_at = now(), decided_by = u WHERE id = i;
    RAISE EXCEPTION 'FAIL: cancelled without reason';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 19b: cancellation needs a reason'; END;
  UPDATE inventory SET status = 'applied', posting = nextval('stock_posting_seq'), decided_at = now(), decided_by = u WHERE id = i;
  BEGIN
    UPDATE inventory SET comment = 'x' WHERE id = i;
    RAISE EXCEPTION 'FAIL: applied inventory changed';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 19c: applied inventory is immutable'; END;
  BEGIN
    INSERT INTO inventory_line (inventory_id, batch_id, expected_qty, counted_qty) VALUES (i, gen_random_uuid(), 1, 1);
    RAISE EXCEPTION 'FAIL: line added to applied inventory';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 19d: applied inventory lines are immutable'; END;
END $$;

-- 20. Документы инвентаризации: списание не отменяется, у партии одно происхождение, излишек цену не меняет
DO $$
DECLARE c uuid; e uuid; u uuid; w uuid; i uuid; m uuid; r uuid; l uuid; b uuid;
BEGIN
  SELECT id INTO c FROM clinic LIMIT 1;
  SELECT a.id, a.employee_id INTO u, e FROM app_user a LIMIT 1;
  INSERT INTO warehouse (clinic_id, name) VALUES (c, 'inv20') RETURNING id INTO w;
  INSERT INTO material (clinic_id, name, category, unit, pack_unit, pack_size) VALUES (c, 'mat20', 'g', 'u', 'p', 1) RETURNING id INTO m;
  INSERT INTO inventory (clinic_id, seq, date, warehouse_id, status, responsible_id, created_by) VALUES (c, 9021, current_date, w, 'draft', e, u) RETURNING id INTO i;
  INSERT INTO inventory_found (inventory_id, material_id, qty, idempotency_key, fingerprint) VALUES (i, m, 5, gen_random_uuid(), '{}');
  UPDATE inventory SET status = 'applied', posting = nextval('stock_posting_seq'), decided_at = now(), decided_by = u WHERE id = i;
  BEGIN
    DELETE FROM inventory_found WHERE inventory_id = i;
    RAISE EXCEPTION 'FAIL: found batch removed from applied inventory';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 20a: found batches of applied inventory are immutable'; END;
  BEGIN
    INSERT INTO stock_move (clinic_id, seq, kind, date, from_id, reason, inventory_id, created_by) VALUES (c, 9021, 'writeoff', current_date, w, 'x', i, u);
    RAISE EXCEPTION 'FAIL: shortage without cause';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 20b: shortage needs a cause'; END;
  INSERT INTO stock_move (clinic_id, seq, kind, date, from_id, reason, inventory_id, cause, created_by) VALUES (c, 9021, 'writeoff', current_date, w, 'x', i, 'y', u);
  BEGIN
    UPDATE stock_move SET cancelled_at = now(), cancelled_by = u, cancel_reason = 'x' WHERE inventory_id = i;
    RAISE EXCEPTION 'FAIL: inventory write-off cancelled';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 20c: inventory write-off cannot be cancelled'; END;
  INSERT INTO stock_receipt (clinic_id, seq, date, warehouse_id, inventory_id, created_by) VALUES (c, 9021, current_date, w, i, u) RETURNING id INTO r;
  INSERT INTO stock_receipt_line (receipt_id, position, material_id, qty, pack_price_kop) VALUES (r, 0, m, 5, 100) RETURNING id INTO l;
  BEGIN
    INSERT INTO stock_batch (warehouse_id, qty) VALUES (w, 5);
    RAISE EXCEPTION 'FAIL: batch without origin';
  EXCEPTION WHEN check_violation OR not_null_violation THEN RAISE NOTICE 'OK 20d: batch has an origin'; END;
  INSERT INTO stock_batch (receipt_line_id, warehouse_id, qty) VALUES (l, w, 5) RETURNING id INTO b;
  UPDATE stock_receipt_line SET pack_price_kop = 200 WHERE id = l;
  BEGIN
    UPDATE stock_receipt_line SET qty = 6 WHERE id = l;
    RAISE EXCEPTION 'FAIL: receipt line changed';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 20e: only the price of a found batch can change'; END;
  INSERT INTO stock_receipt_line (receipt_id, position, batch_id, material_id, qty, pack_price_kop) VALUES (r, 1, b, m, 1, 200) RETURNING id INTO l;
  BEGIN
    UPDATE stock_receipt_line SET pack_price_kop = 300 WHERE id = l;
    RAISE EXCEPTION 'FAIL: surplus price changed';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 20f: surplus keeps the price of its batch'; END;
END $$;

-- 21. У каждой кассы свой счёт в «Финансах».
DO $$
DECLARE c uuid := pg_temp.id('c1');
BEGIN
  IF (SELECT count(*) FROM fin_account WHERE register_id IN (pg_temp.id('ca1'), pg_temp.id('ca2')) AND kind = 'till') <> 2 THEN RAISE EXCEPTION 'FAIL: register without account'; END IF;
  RAISE NOTICE 'OK 21a: every register gets its own account';
  BEGIN
    INSERT INTO fin_account (clinic_id, name, kind, sort_order) VALUES (c, 'x', 'till', 9);
    RAISE EXCEPTION 'FAIL: till without register';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 21b: till account belongs to a register'; END;
END $$;

ROLLBACK;
