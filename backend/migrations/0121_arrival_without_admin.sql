-- Решение 29.12.2026: администраторов в клинике не будет. Приход и документы пациента оформляет врач или ассистент.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission
FROM role r CROSS JOIN (VALUES ('appointment.arrive'), ('patient.edit')) AS p (permission)
WHERE r.code IN ('doctor', 'assistant')
ON CONFLICT DO NOTHING;
