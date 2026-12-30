-- Решение владельца 30.12.2026: врач принимает оплату прямо в приёме, в том числе наличные, и ведёт смену своей кассы.
INSERT INTO role_permission (role_id, permission)
SELECT id, 'payment.create' FROM role WHERE code = 'doctor'
ON CONFLICT DO NOTHING;
