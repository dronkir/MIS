-- Решение владельца 30.12.2026: врач не видит телефон и почту пациента. Остальные, кто работает с пациентами, видят.
INSERT INTO role_permission (role_id, permission)
SELECT id, 'patient.contacts.view' FROM role WHERE code IN ('admin', 'operator', 'assistant', 'manager')
ON CONFLICT DO NOTHING;
