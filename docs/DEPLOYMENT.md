# Развёртывание

Целевая инфраструктура: один регион в ЕС (решение владельца). Минимальная схема — один сервер с Docker;
при росте — управляемый PostgreSQL и несколько экземпляров API за балансировщиком.

## Компоненты

| Компонент | Образ | Примечание |
|---|---|---|
| PostgreSQL 16 | управляемый (рекомендуется) или `postgres:16-alpine` | ежедневные бэкапы + PITR |
| Миграции | `apps/api/Dockerfile`, команда `node dist/src/db/migrate.cli.js` | одноразовый запуск перед API при каждом релизе |
| API | `apps/api/Dockerfile` | stateless, масштабируется горизонтально |
| Web | `apps/web/Dockerfile` (nginx) | раздаёт SPA и проксирует `/api` на API |
| SMTP | любой провайдер (Amazon SES, Mailgun, SendGrid…) | `MAIL_TRANSPORT=smtp`, `SMTP_URL` |

Перед web нужен TLS-терминатор (Caddy, Traefik, облачный балансировщик) с HTTPS.

## Роли базы данных

1. Владелец схемы (выполняет миграции): `DATABASE_MIGRATOR_URL`.
2. Роль API (создаёт администратор БД, пароль — из менеджера секретов):
   ```sql
   -- роль crm_app создаётся первой миграцией
   CREATE ROLE crm_api LOGIN PASSWORD '...' NOSUPERUSER NOBYPASSRLS INHERIT;
   GRANT crm_app TO crm_api;
   GRANT CONNECT ON DATABASE crm TO crm_api;
   ```
   В production `DB_ENSURE_APP_LOGIN` не включайте.

## Переменные окружения API

| Переменная | Обязательна | Описание |
|---|---|---|
| `NODE_ENV` | да | `production` |
| `DATABASE_URL` | да | подключение роли `crm_api` |
| `DATABASE_POOL_MAX` | нет | размер пула (по умолчанию 20) |
| `JWT_SECRET` | да | ≥ 32 символов, случайный (`openssl rand -base64 48`) |
| `DATA_ENCRYPTION_KEY` | рекомендуется | ≥ 32 символов; ключ шифрования секретов в БД (вебхуки). Без него выводится из `JWT_SECRET` — тогда смена `JWT_SECRET` делает сохранённые секреты нечитаемыми. |
| `PUBLIC_API_URL` | нет | Публичный адрес, по которому платёжные сервисы присылают уведомления (`…/api/v1/payments/…`). По умолчанию `APP_URL` (веб проксирует `/api`). |
| `MONOBANK_API_URL` | нет | По умолчанию `https://api.monobank.ua`. |
| `NOVAPOSHTA_API_URL` | нет | По умолчанию `https://api.novaposhta.ua/v2.0/json/`. Для разработки — заглушки `node apps/web/e2e/fake-carriers.mjs 4010` и `http://127.0.0.1:4010/`. |
| `UKRPOSHTA_API_URL` | нет | По умолчанию `https://www.ukrposhta.ua/` (к нему добавляются `ecom/0.0.1/…` и `status-tracking/0.0.1/…`; песочница Укрпошты — `https://dev.ukrposhta.ua/`). Заглушка для разработки — `http://127.0.0.1:4011/`. |
| `BINOTEL_API_URL` | нет | По умолчанию `https://api.binotel.com/api/4.0/`. Заглушка для разработки — `http://127.0.0.1:4012/` (ключ `bkey`, секрет `bsecret`). |
| `RINGOSTAT_API_URL` | нет | По умолчанию `https://api.ringostat.net/`. |
| `WORKER_ENABLED` | нет | `true` (по умолчанию) — этот экземпляр API отправляет вебхуки и проверяет статусы посылок. Несколько экземпляров могут работать одновременно. |
| `PLATFORM_ADMIN_EMAILS` | нет | E-mail владельцев платформы через запятую: им доступен раздел «Платформа» (тарифы, организации). Работает после подтверждения e-mail. |
| `WEBHOOKS_ALLOW_PRIVATE` | нет | Только для разработки: вебхуки на `http://` и локальные адреса. В production запрещено. |
| `APP_URL` | да | публичный адрес веб-приложения (ссылки в письмах) |
| `CORS_ORIGINS` | да | адреса веб-приложения через запятую |
| `COOKIE_SECURE` | нет | в production по умолчанию `true` (нужен HTTPS) |
| `TRUST_PROXY` | да за прокси | `true`, чтобы видеть реальные IP клиентов |
| `MAIL_TRANSPORT`, `SMTP_URL`, `MAIL_FROM` | да | `smtp` и адрес SMTP-сервера |
| `ACCESS_TOKEN_TTL_SECONDS`, `REFRESH_TOKEN_TTL_DAYS` | нет | 900 и 30 по умолчанию |
| `AUTH_RATE_LIMIT_PER_MINUTE`, `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_LOCK_MINUTES` | нет | 10, 10, 15 |

## Порядок релиза

1. Собрать образы (CI): `docker build -f apps/api/Dockerfile .`, `docker build -f apps/web/Dockerfile .`.
2. Запустить миграции (одноразовый контейнер API-образа с `DATABASE_MIGRATOR_URL`). Раннер берёт advisory-lock,
   поэтому параллельный запуск безопасен; изменённая после применения миграция — ошибка.
3. Обновить API (rolling update; health-check `GET /api/v1/health`), затем web.

Миграции пишутся совместимыми с предыдущей версией API (expand → migrate → contract), чтобы обновление шло без простоя.

## Обслуживание

- Журнал аудита секционирован по месяцам: `SELECT app.ensure_audit_partition(date_trunc('month', now() + interval '1 month')::date);`
  запускать ежемесячно (будет автоматизировано воркером; до тех пор записи попадают в секцию по умолчанию).
- Бэкапы: проверять восстановление не реже раза в месяц.
