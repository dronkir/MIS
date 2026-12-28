-- Мобильное приложение пациента: тот же публичный фасад, что у кабинета на сайте, но свой срок сеанса и своя пометка канала.

-- Откуда вошёл пациент. Значения те же, что в appointment_history.channel.
ALTER TABLE cabinet_session
    ADD COLUMN channel text NOT NULL DEFAULT 'site' CHECK (channel IN ('site', 'mobile'));

-- Пусто — жалобу внёс сотрудник. До появления приложения сам пациент мог внести её только на сайте.
ALTER TABLE patient_complaint
    ADD COLUMN channel text CHECK (channel IN ('site', 'mobile'));
UPDATE patient_complaint SET channel = 'site' WHERE created_by IS NULL;

-- mobile — галочка в приложении, как site на сайте. pep_app остаётся для подписи документов электронной подписью.
ALTER TABLE patient_document
    DROP CONSTRAINT patient_document_signature_kind_check,
    ADD CONSTRAINT patient_document_signature_kind_check
        CHECK (signature_kind IN ('paper', 'pep_kiosk', 'pep_app', 'site', 'mobile'));
