-- Решение 29.12.2026: картой и по СБП пациент платит в киоске сам, наличные принимает ассистент.
-- Вместе с оплатой право даёт кассовую смену и чеки коррекции. Возврат и согласование скидок остаются у управляющей.
INSERT INTO role_permission (role_id, permission)
SELECT id, 'payment.create' FROM role WHERE code = 'assistant'
ON CONFLICT DO NOTHING;
