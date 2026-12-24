-- Общая часть бэкенда и блок 1: вход, сотрудники и пользователи (СОТ, АДМ-01, АДМ-03, НФ-06).
--
-- Номера миграций закреплены за блоками, чтобы параллельные ветки не сталкивались:
-- 0010–0019 общая часть и сотрудники, 0020–0029 пациенты, 0030–0039 прейскурант и справочники,
-- 0040–0049 график, 0050–0059 запись, 0060–0069 план и приём, 0070–0079 касса,
-- 0080–0089 финансы и материалы, 0090–0099 напоминания, 0100–0109 отчёты.

-- =====================================================================
-- Сотрудник (СОТ-02, СОТ-06)
-- =====================================================================
ALTER TABLE employee
    ADD COLUMN position        text,
    ADD COLUMN job_title       text,            -- название должности, если position = 'other'
    ADD COLUMN practice_since  smallint,
    ADD COLUMN bio             text CHECK (length(bio) <= 300),
    ADD COLUMN dismiss_reason  text;

UPDATE employee SET position = CASE WHEN is_doctor THEN 'doctor' ELSE 'other' END,
                    job_title = CASE WHEN is_doctor THEN NULL ELSE 'Не указана' END;

ALTER TABLE employee
    ALTER COLUMN position SET NOT NULL,
    ADD CONSTRAINT employee_position_known
        CHECK (position IN ('admin', 'operator', 'doctor', 'assistant', 'manager', 'other')),
    ADD CONSTRAINT employee_doctor_position CHECK (is_doctor = (position = 'doctor')),
    ADD CONSTRAINT employee_job_title CHECK ((position = 'other') = (job_title IS NOT NULL)),
    ADD CONSTRAINT employee_dismissed CHECK ((fired_at IS NULL) = (dismiss_reason IS NULL));

CREATE TRIGGER employee_no_delete BEFORE DELETE ON employee FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO specialty (code, name) VALUES
    ('therapist',     'терапевт'),
    ('prosthodontist','ортопед'),
    ('surgeon',       'хирург'),
    ('orthodontist',  'ортодонт'),
    ('periodontist',  'пародонтолог'),
    ('hygienist',     'гигиенист')
ON CONFLICT (code) DO NOTHING;

-- =====================================================================
-- Пользователь (СОТ-03…05, НФ-06)
-- =====================================================================
ALTER TABLE app_user
    ADD COLUMN locked_until  timestamptz,       -- пауза после пяти неверных паролей
    ADD COLUMN block_reason  text;
UPDATE app_user SET block_reason = 'Не указана' WHERE is_blocked;
ALTER TABLE app_user
    ADD CONSTRAINT app_user_block_reason CHECK (is_blocked = (block_reason IS NOT NULL));

CREATE TRIGGER app_user_no_delete BEFORE DELETE ON app_user FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE INDEX user_session_active_idx ON user_session (user_id) WHERE revoked_at IS NULL;

-- =====================================================================
-- Роли и права. Совпадают с web/src/domain/permissions.ts (проверяет тест
-- backend/test/permissions-match-web.test.ts), пока демо живёт на своей матрице.
-- =====================================================================
INSERT INTO role (code, name, is_system) VALUES
    ('admin',     'Администратор', true),
    ('operator',  'Оператор КЦ',   true),
    ('doctor',    'Врач',          true),
    ('assistant', 'Ассистент',     true),
    ('manager',   'Управляющий',   true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission
  FROM (VALUES
    ('admin', ARRAY['schedule.view', 'appointment.create', 'appointment.manage', 'appointment.arrive',
                    'patient.view', 'patient.card.view', 'patient.edit', 'plan.view', 'payment.create', 'report.view']),
    ('operator', ARRAY['schedule.view', 'appointment.create', 'appointment.manage', 'patient.view']),
    ('doctor', ARRAY['schedule.view', 'doctor.day', 'appointment.start', 'patient.view', 'patient.card.view',
                     'patient.medical.view', 'consent.ids.sign', 'encounter.edit', 'plan.view', 'plan.edit',
                     'health_form.edit', 'report.view', 'report.own.view']),
    ('assistant', ARRAY['schedule.view', 'doctor.day', 'patient.view', 'patient.card.view', 'patient.medical.view',
                        'plan.view', 'materials.manage', 'report.view', 'roster.edit']),
    ('manager', ARRAY['schedule.view', 'appointment.create', 'appointment.manage', 'appointment.arrive',
                      'patient.view', 'patient.card.view', 'patient.edit', 'plan.view', 'payment.create',
                      'refund.create', 'discount.approve', 'settings.notifications', 'finance.manage',
                      'materials.manage', 'materials.cost.view', 'report.view', 'report.clinic.view',
                      'staff.manage', 'roster.edit', 'roster.manage'])
  ) AS m(code, permissions)
  JOIN role r ON r.code = m.code
 CROSS JOIN LATERAL unnest(m.permissions) AS p(permission)
ON CONFLICT DO NOTHING;

-- =====================================================================
-- Журнал действий (АДМ-03): цепочку хэшей считает БД, код её не может пропустить.
-- Блокировка держится до конца транзакции, поэтому пишите в журнал последним шагом.
-- =====================================================================
ALTER TABLE audit_log ADD COLUMN summary text;  -- человекочитаемо: «роли: Врач → Врач, Управляющий»
CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id, id DESC);

CREATE FUNCTION audit_log_row_hash(r audit_log) RETURNS bytea LANGUAGE sql STABLE AS $$
    SELECT sha256(convert_to(jsonb_build_array(
        r.id, extract(epoch FROM r.at), r.user_id, r.session_id, host(r.ip), r.action, r.entity,
        r.entity_id, r.patient_id, r.diff, r.summary, encode(r.prev_hash, 'hex'))::text, 'UTF8'))
$$;

CREATE FUNCTION audit_log_chain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('audit_log_chain'));
    -- Номер берём заново уже под блокировкой: иначе порядок номеров разойдётся с порядком цепочки.
    NEW.id := nextval(pg_get_serial_sequence('audit_log', 'id'));
    NEW.prev_hash := (SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1);
    NEW.hash := audit_log_row_hash(NEW);
    RETURN NEW;
END $$;
CREATE TRIGGER audit_log_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_chain();

-- Первая строка, на которой цепочка нарушена; NULL — журнал цел. Строки до этой миграции хэша не имеют.
CREATE FUNCTION audit_log_first_broken() RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT min(id) FROM (
        SELECT a.id, a.hash, a.prev_hash, audit_log_row_hash(a) AS expected,
               lag(a.hash) OVER (ORDER BY a.id) AS prev
          FROM audit_log a
    ) x
    WHERE x.hash IS NOT NULL AND (x.hash <> x.expected OR x.prev_hash IS DISTINCT FROM x.prev)
$$;
