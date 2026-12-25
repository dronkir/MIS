-- Составные услуги «под ключ» (файл клиники «Услуги», 21.12.2026).
--
-- Правило: в план лечения и в приём добавляется сама услуга — одна строка, одна цена,
-- одна позиция в чеке. Что в неё входит, хранится отдельно и только показывается:
-- раскрытием на экране и отдельным столбцом «Что входит в услугу» при печати.
-- Цены у состава нет: компоненты не тарифицируются и не списываются по отдельности.

ALTER TABLE service
    ADD COLUMN summary     text,               -- кратко для пациента: приложение, терминал
    ADD COLUMN doctor_note text;               -- подсказка врачу (каналы, степень загрязнения); в печать не идёт

CREATE TABLE service_component (               -- состав услуги в прейскуранте (редактируемый)
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    service_id  uuid NOT NULL REFERENCES service(id) ON DELETE CASCADE,
    position    smallint NOT NULL CHECK (position > 0),
    name        text NOT NULL CHECK (btrim(name) <> ''),
    UNIQUE (service_id, position)
);

-- Снимок состава на момент добавления — по тому же принципу, что unit_price_kop (ПЛН-03):
-- согласованная смета и закрытый приём печатаются так, как были подписаны,
-- даже если состав в прейскуранте потом поменяли.
ALTER TABLE treatment_plan_item
    ADD COLUMN includes text[] NOT NULL DEFAULT '{}';
ALTER TABLE rendered_service
    ADD COLUMN includes text[] NOT NULL DEFAULT '{}';
