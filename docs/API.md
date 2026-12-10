# REST API v1

База: `/api/v1`. Формат — JSON. Аутентификация — заголовок `Authorization: Bearer <accessToken>`.
Refresh-токен передаётся только в HttpOnly-cookie `crm_rt` (выставляет сервер).
Ошибки: `{"error": {"code": "permission_denied"}, "requestId": "…"}`; у каждого ответа есть заголовок `x-request-id`.

Обозначения: 🌐 — без токена; 👤 — нужен вход, организация не обязательна; 🏢 — нужен вход и выбранная организация
(в скобках — требуемое право).

## Аутентификация

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/auth/register` | 🌐 | `{email, password, fullName, locale?, organization?: {name, slug?, baseCurrency?, defaultLocale?, timezone?, countryCode?}}` → `{accessToken, expiresIn, tenantId}` + cookie. Отправляет письмо подтверждения. |
| POST | `/auth/login` | 🌐 | `{email, password, tenantId?}` → токен. После 10 неудачных попыток — блокировка на 15 мин (`account_locked`). |
| POST | `/auth/refresh` | 🌐 cookie | Ротация refresh-токена → новый access token. Повтор старого токена отзывает сессию (`session_reused`). |
| POST | `/auth/logout` | 🌐 cookie | Отзывает сессию. |
| POST | `/auth/switch-organization` | 👤 | `{tenantId}` → новый access token для другой своей организации. |
| POST | `/auth/verify-email` | 🌐 | `{token}` из письма. |
| POST | `/auth/resend-verification` | 👤 | Повторное письмо подтверждения. |
| POST | `/auth/forgot-password` | 🌐 | `{email}` → всегда 204 (не раскрывает наличие аккаунта). |
| POST | `/auth/reset-password` | 🌐 | `{token, password}`; завершает все сессии. |
| POST | `/auth/change-password` | 👤 | `{currentPassword, newPassword}`; завершает сессии на других устройствах. |

Политика пароля: 10–128 символов, хотя бы одна буква и одна цифра.

## Профиль и организации

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/me` | 👤 | `{user, organizations[], current: {organization, memberId, isOwner, permissions[]} \| null}` |
| PATCH | `/me` | 👤 | `{fullName?, locale?, phone?}` |
| GET | `/organizations` | 👤 | Мои организации. |
| POST | `/organizations` | 👤 | Создать организацию (я — владелец). |
| GET | `/organization` | 🏢 (`org.settings.read`) | Текущая организация. |
| PATCH | `/organization` | 🏢 (`org.settings.update`) | `{name?, baseCurrency?, defaultLocale?, timezone?, countryCode?}` |

Валюты: `UAH`, `USD`, `EUR`. Языки: `uk`, `en`.

## Сотрудники и приглашения

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/members?q=` | 🏢 (`team.member.read`) | Сотрудники с ролями; поиск по имени, e-mail, должности. |
| GET | `/members/:id` | 🏢 (`team.member.read`) | |
| PATCH | `/members/:id` | 🏢 (`team.member.update`) | `{roleIds?, position?, status?: "active"\|"disabled"}`. Нельзя менять доступ владельца и свой. |
| GET | `/invitations` | 🏢 (`team.member.invite`) | Ожидающие приглашения. |
| POST | `/invitations` | 🏢 (`team.member.invite`) | `{email, roleIds[], position?}` → `{invitation, inviteUrl, emailSent}`. Срок — 7 дней. |
| POST | `/invitations/:id/resend` | 🏢 (`team.member.invite`) | Новая ссылка и срок. |
| DELETE | `/invitations/:id` | 🏢 (`team.member.invite`) | Отозвать. |
| GET | `/invitations/preview?org=&token=` | 🌐 | `{organizationName, email, status, accountExists}` для страницы приглашения. |
| POST | `/invitations/accept` | 👤 | `{tenantId, token}`; e-mail пользователя должен совпадать с приглашённым. |

## Роли и права

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/permissions` | 🏢 (`team.role.read`) | Каталог прав. |
| GET | `/roles` | 🏢 (`team.role.read`) | Роли с правами и числом сотрудников. |
| GET | `/roles/:id` | 🏢 (`team.role.read`) | |
| POST | `/roles` | 🏢 (`team.role.manage`) | `{name, description?, permissions[]}` |
| PATCH | `/roles/:id` | 🏢 (`team.role.manage`) | Системную роль Administrator менять нельзя, Employee — только права и описание. |
| DELETE | `/roles/:id` | 🏢 (`team.role.manage`) | Нельзя удалить системную или назначенную роль (`role_in_use`). |

## Журнал действий

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/audit-log?limit=&cursor=` | 🏢 (`audit.log.read`) | `{items[], nextCursor}`; от новых к старым. |

## Служебное

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/health` | 🌐 | Проверка API и БД. |

Машиночитаемая спецификация OpenAPI запланирована (см. [TASKS.md](TASKS.md)).
