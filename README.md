# МиниМис

Система управления стоматологической клиникой: запись, медкарта, зубная формула, план лечения, касса, документы, отчёты, напоминания пациентам. Этап 1 — ядро к открытию 06.02.2027; этапы 3 — терминал самообслуживания и мобильное приложение на том же API.

- Архитектура: [`docs/architecture.md`](docs/architecture.md)
- Архитектурные решения: [`docs/adr/`](docs/adr/)
- Схема БД: [`backend/migrations/0001_init.sql`](backend/migrations/0001_init.sql)

## Структура

| Папка | Что внутри |
|---|---|
| `backend/` | API и worker (Node.js 22, NestJS, PostgreSQL 16) |
| `web/` | Веб-клиент персонала (React + Vite) |
| `packages/api-client/` | OpenAPI и типизированный клиент — общий для всех фронтов |
| `mobile/` | Приложение пациента для iPhone и Android: оболочка Capacitor, экраны из `web/` |
| `kiosk/` | Этап 3, пока только правила |
| `site/bitrix/` | Компонент с кабинетом пациента для сайта клиники |
| `infra/` | docker-compose, Caddy, резервное копирование |
| `docs/` | Архитектура, ADR, регламенты |

## Быстрый старт

```bash
corepack enable
pnpm install
# PostgreSQL 16 локально или в Docker:
docker run -d --name mm-db -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=minimis -p 5432:5432 postgres:16-alpine
export DATABASE_URL=postgres://postgres:dev@localhost:5432/minimis
pnpm --filter @minimis/backend db:migrate
pnpm --filter @minimis/backend db:test     # проверка инвариантов схемы
pnpm --filter @minimis/backend build && pnpm --filter @minimis/backend start   # http://localhost:3000/api/docs
pnpm --filter @minimis/web dev                                                 # http://localhost:5173
```

## Правила

- В `main` — только через PR с одобрением и зелёным CI.
- Реальные персональные данные пациентов в репозитории, тестах и на тестовом стенде запрещены.
- Требования ТЗ указываются номерами (РАС-04, КСС-01) в задачах и PR.
