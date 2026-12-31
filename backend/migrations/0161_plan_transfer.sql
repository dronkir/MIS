-- Решение владельца 30.12.2026: врач ушёл, заболел или отказался — его план другому врачу передаёт управляющая.
INSERT INTO role_permission (role_id, permission)
SELECT id, 'plan.transfer' FROM role WHERE code = 'manager'
ON CONFLICT DO NOTHING;
