# andQ

Мультитенантная CRM/ERP-платформа для малого, среднего и крупного бизнеса (SaaS по подписке):
CRM, B2B, e-commerce, склад, финансы и бухучёт, логистика, команда, автоматизация, аналитика.

**Текущее состояние: этап 0 (фундамент) завершён, идёт этап 1 (ядро CRM).** Работают регистрация и вход,
организации (изолированные арендаторы), сотрудники, приглашения, роли и права с областями видимости, журнал действий,
структура компании (юрособы и ФОП, филиалы, отделы) и клиенты (компании, контакты, теги, дополнительные поля, заметки
и история взаимодействий), сделки с воронками и канбан-доской, задачи с напоминаниями, импорт клиентов из CSV/Excel,
каталог товаров и услуг с вариантами, склады, приход/списание/перемещение/инвентаризация, партии со сроками годности
и серийные номера, заказы клиентов с резервом, отгрузкой и возвратами, счета с печатной формой и оплаты; веб-интерфейс на украинском
и английском, главная панель с KPI за период, спецификация OpenAPI и Swagger UI (`/api/docs/`). Следующие модули
появятся по дорожной карте; что готово и что дальше — в [docs/TASKS.md](docs/TASKS.md).

| Документ | Содержание |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | архитектура, мультитенантность, права, как добавить модуль |
| [docs/API.md](docs/API.md) | REST API v1: все эндпоинты (интерактивно — `/api/docs/`, спецификация — `/api/v1/openapi.json`) |
| [docs/SECURITY.md](docs/SECURITY.md) | меры безопасности |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | развёртывание в production |
| [docs/TASKS.md](docs/TASKS.md) | выполненные задачи, план, известные ограничения |
| [db/reference/schema.sql](db/reference/schema.sql) | целевая схема БД (v0.3), из которой по этапам создаются миграции |

## Стек

TypeScript везде · **API**: NestJS 12, Drizzle ORM, PostgreSQL 16 (Row Level Security) ·
**Web**: React 19, Vite, TanStack Router/Query, Tailwind CSS 4, i18next · **Тесты**: Vitest (API — на реальной PostgreSQL), Playwright (UI smoke) ·
**Поставка**: Docker, docker compose, nginx · pnpm workspaces.

## Быстрый запуск (Docker)

Нужны Docker и Docker Compose.

```bash
cp .env.example .env        # задайте пароли и JWT_SECRET (openssl rand -base64 48)
docker compose up --build
```

- Приложение: http://localhost:8080 — зарегистрируйтесь, указав название компании.
- Письма (подтверждение почты, сброс пароля, приглашения) перехватывает Mailpit: http://localhost:8025.
- PostgreSQL доступен на `localhost:5433` (переменная `DB_PORT`).

Миграции применяются автоматически сервисом `migrate` перед стартом API.

## Разработка без Docker

Нужны Node.js 22+, pnpm 10 (`corepack enable`), PostgreSQL 16.

```bash
pnpm install
pnpm --filter @crm/shared build

# API
cp apps/api/.env.example apps/api/.env     # проверьте строки подключения к PostgreSQL
createdb crm                                # или через psql: create database crm
cd apps/api && set -a && . ./.env && set +a
pnpm db:migrate                             # миграции + роль crm_api для разработки
pnpm dev                                    # http://localhost:3000/api/v1/health

# Web (в другом терминале)
pnpm dev:web                                # http://localhost:5173 (проксирует /api на :3000)
```

В режиме разработки письма не отправляются, а печатаются в лог API вместе со ссылками (`MAIL_TRANSPORT=log`).

## Тесты

```bash
# API: e2e на реальной PostgreSQL; тесты сами создают и пересоздают БД crm_test
TEST_DATABASE_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm --filter @crm/api test
pnpm --filter @crm/web test           # проверки переводов и утилит
pnpm typecheck

# UI smoke-тест в браузере против запущенного стенда (нужен Playwright + Chromium)
BASE_URL=http://localhost:8080 node apps/web/e2e/smoke.mjs
# + шаги «Доставка» и «Телефонія»: API запущен с NOVAPOSHTA_API_URL=http://127.0.0.1:4010/,
# UKRPOSHTA_API_URL=http://127.0.0.1:4011/ и BINOTEL_API_URL=http://127.0.0.1:4012/
FAKE_CARRIERS_PORT=4010 BASE_URL=http://localhost:8080 node apps/web/e2e/smoke.mjs
```

Те же проверки выполняет GitHub Actions (`.github/workflows/ci.yml`) на каждый PR.

## Структура

```
apps/
  api/            NestJS REST API
    migrations/   SQL-миграции (источник истины для схемы БД)
    src/common/   авторизация, транзакция арендатора, ошибки, валидация
    src/db/       подключение, Drizzle-описание таблиц, раннер миграций
    src/modules/  auth, organizations, members, invitations, roles, audit, mail, users, health
    test/         e2e-тесты API
  web/            React SPA
    src/pages/    экраны; src/components/ — UI-кит и каркас; src/i18n/ — переводы uk/en
    e2e/          браузерный smoke-тест
packages/
  shared/         общее для API и web: права, языки, валюты, схемы валидации (zod)
db/reference/     целевая схема БД v0.3 и её тесты (проектный документ)
docs/             документация
```
