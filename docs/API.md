# REST API v1

База: `/api/v1`. Формат — JSON. Аутентификация — заголовок `Authorization: Bearer <accessToken>`.
Refresh-токен передаётся только в HttpOnly-cookie `crm_rt` (выставляет сервер).
Ошибки: `{"error": {"code": "permission_denied"}, "requestId": "…"}`; у каждого ответа есть заголовок `x-request-id`.

Обозначения: 🌐 — без токена; 👤 — нужен вход, организация не обязательна; 🏢 — нужен вход и выбранная организация
(в скобках — требуемое право); 🔑 — API-ключ интернет-магазина в заголовке `X-Api-Key`.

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

## Структура компании

Удаление — архивирование (`deleted_at`): документы сохраняют ссылки. Чтение — право `org.settings.read`, изменение — `org.structure.manage`.

| Метод | Путь | Описание |
|---|---|---|
| GET / POST | `/legal-entities` | Юрособы и ФОП: `{kind: "company"\|"fop", name, shortName?, taxId?, vatPayer?, vatNumber?, countryCode?, currency?, legalAddress?, iban?, bankName?, directorName?, isDefault?}`. Для UA проверяются контрольные цифры ЄДРПОУ/РНОКПП, 12 цифр ІПН платника ПДВ и IBAN (mod-97). Первая юрособа становится основной. |
| PATCH / DELETE | `/legal-entities/:id` | Нельзя архивировать юрособу с филиалами (`legal_entity_in_use`). При архивировании основной основной становится другая. |
| GET / POST | `/branches` | Филиалы: `{name, code?, legalEntityId?, isMain?, timezone?, address?, phone?}`; ровно один главный; название уникально. В списке — `memberCount`. |
| PATCH / DELETE | `/branches/:id` | Нельзя архивировать филиал с сотрудниками или отделами. |
| GET / POST | `/departments` | Отделы (дерево): `{name, branchId?, parentId?, headMemberId?}`. Циклы запрещены (`department_cycle`). |
| PATCH / DELETE | `/departments/:id` | Нельзя архивировать отдел с сотрудниками или подотделами. |

Сотрудники: `PATCH /members/:id` принимает `branchId` и `departmentId`; `GET /members?branchId=&departmentId=` — фильтр.

## Клиенты (CRM)

Права: `crm.client.read` / `update` / `delete` действуют в пределах области видимости роли (см. ARCHITECTURE.md),
`crm.client.create` — создание, `crm.settings.manage` — теги и дополнительные поля. Новый клиент по умолчанию
закрепляется за создателем. Удаление компаний и контактов мягкое. PATCH меняет только переданные поля.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/companies?q=&tagId=&ownerId=&kind=customer\|supplier&sort=&page=&limit=` | `{items[], total, page, limit}`. Поиск по названию, e-mail, телефону (по цифрам, без учёта пробелов и ведущего 0), коду; `ownerId=none` — без ответственного; `sort`: `name`, `created`, `updated` (с `-` — по убыванию). |
| POST | `/companies` | `{name, legalName?, taxId?, isCustomer?, isSupplier?, industry?, website?, email?, phone?, address?, description?, currency?, paymentTermsDays?, ownerId?, branchId?, tagIds?, customFields?}`. 8 или 10 цифр в `taxId` проверяются как ЄДРПОУ/РНОКПП; код уникален среди компаний (`company_tax_id_taken`). |
| GET / PATCH / DELETE | `/companies/:id` | Карточка: поля, теги, контактные лица, `canEdit`, `canDelete`. Если после PATCH запись передана другому и больше не видна — ответ `{id, ownerId, accessLost: true}`. |
| POST | `/companies/:id/contacts` | Привязать контакт: `{contactId, role?, isPrimary?}`. |
| PATCH / DELETE | `/companies/:id/contacts/:contactId` | `{role?, isPrimary?}` / отвязать. Основной контакт у компании один. |
| GET | `/contacts?q=&tagId=&ownerId=&companyId=&sort=&page=&limit=` | Поиск по ФИО (несколько слов в любом порядке), e-mail, телефону. |
| POST | `/contacts` | `{firstName?, lastName?, middleName?, email?, phone?, position?, birthday?, description?, consentMarketing?, ownerId?, tagIds?, customFields?, companyId?, companyRole?}`; нужно хотя бы имя, фамилия, e-mail или телефон. Дата согласия на рассылки фиксируется автоматически. |
| GET / PATCH / DELETE | `/contacts/:id` | Карточка с компаниями, где работает контакт. |
| GET | `/timeline?companyId=\|contactId=\|dealId=&limit=&before=` | `{pinned[], items[], nextBefore}` — заметки и взаимодействия, от новых к старым. |
| POST | `/notes` | `{companyId\|contactId\|dealId, body, isPinned?}` — нужно право изменения записи. |
| PATCH / DELETE | `/notes/:id` | Текст меняет только автор; закрепить может любой с правом изменения записи; удалить — автор или тот, кто может удалить запись. |
| POST | `/activities` | `{companyId\|contactId\|dealId, kind: call\|email\|meeting\|message\|visit, direction?, subject?, body?, occurredAt?, durationMin?}`. |
| DELETE | `/activities/:id` | Автор или тот, кто может удалить запись. |
| GET / POST | `/tags` | `{name, color}`; в списке — `usage`. |
| PATCH / DELETE | `/tags/:id` | Удаление снимает тег со всех записей. |
| GET / POST | `/custom-fields?entityType=company\|contact` | `{entityType, key, label, dataType: text\|number\|date\|bool\|select\|url, options?, isRequired?, sortOrder?}`. Значения передаются в `customFields: {key: value}` записи; неизвестные ключи и неверные типы отклоняются, пустое значение удаляет поле. |
| PATCH / DELETE | `/custom-fields/:id` | Меняются только название, варианты, обязательность, порядок. Удаление стирает значения из всех записей. |

## Сделки и воронки

Права: `crm.deal.read` / `update` / `delete` — в пределах области видимости роли (по ответственному), `crm.deal.create` —
создание, `crm.pipeline.manage` — настройка воронок. Каждая организация при создании получает воронку «Продажі»
(«Sales») с этапами Новий → Кваліфікація → Пропозиція → Переговори → Успішно / Програно.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/pipelines` | Воронки с этапами (`kind: open\|won\|lost`, `probability`, `color`, `dealCount`); основная — первой. |
| POST | `/pipelines` | `{name, currency?, isDefault?, stages: [{id?, name, kind, probability?, color}]}` — 3–20 этапов в нужном порядке, ровно один `won`, один `lost`, хотя бы один `open`, имена различаются. |
| PATCH / DELETE | `/pipelines/:id` | Список этапов заменяется целиком: этапы без `id` создаются, отсутствующие удаляются (`stage_in_use`, если на этапе есть сделки); тип этапа со сделками не меняется (`stage_kind_locked`). Основную воронку удалить нельзя (`default_pipeline_required`), воронку со сделками — тоже (`pipeline_in_use`). |
| GET | `/deals?q=&pipelineId=&stageId=&status=open\|won\|lost&ownerId=&companyId=&contactId=&tagId=&sort=&page=&limit=` | `{items[], total, page, limit}`; поиск по названию сделки и компании; `sort`: `created`, `amount`, `close`, `updated` (с `-` — по убыванию). |
| GET | `/deals/board?pipelineId=&q=&ownerId=` | Канбан: этапы с количеством, суммами по валютам и до 100 последних сделок на этап. |
| POST | `/deals` | `{title, pipelineId?, stageId?, companyId?, contactId?, amount?, currency?, expectedCloseDate?, source?, description?, ownerId?, tagIds?}`. По умолчанию — основная воронка, первый открытый этап, валюта воронки или организации, ответственный — создатель. `amount` — число или строка `"125000,50"`. |
| GET / PATCH / DELETE | `/deals/:id` | Карточка с историей этапов, `canEdit`, `canDelete`. PATCH не меняет этап (для этого `move`). Удаление мягкое. |
| POST | `/deals/:id/move` | `{stageId, lostReason?}` — этап той же или другой воронки. Этап `won`/`lost` закрывает сделку (`closedAt`), возврат на открытый этап — открывает снова. Каждое перемещение пишется в историю и журнал (`deal.moved/won/lost`). |

## Задачи и напоминания

Права: `task.task.read` / `update` / `delete` — в пределах области видимости роли, где «своей» считается задача, в
которой сотрудник исполнитель **или** автор; `task.task.create` — создание. Задачу можно привязать к компании, контакту
и/или сделке (нужен доступ к ним).

| Метод | Путь | Описание |
|---|---|---|
| GET | `/tasks?assigneeId=me\|none\|<id>&createdBy=me&status=active\|open\|done\|canceled&due=overdue\|today\|week\|none&companyId=&contactId=&dealId=&q=&page=&limit=` | По умолчанию активные. «Сегодня» и «неделя» считаются в часовом поясе организации. В строке — `overdue`, имена, связи, `canEdit`, `canDelete`. |
| POST | `/tasks` | `{title, description?, priority: 1\|2\|3, dueAt?, remindAt?, assigneeId?, companyId?, contactId?, dealId?}`; даты — ISO 8601 с часовым поясом. По умолчанию исполнитель — создатель. |
| GET / PATCH / DELETE | `/tasks/:id` | PATCH дополнительно принимает `status: open\|done\|canceled` (фиксирует `completedAt`). Изменение `remindAt` снова включает напоминание. |
| GET | `/tasks/reminders` | Для текущего сотрудника, без отдельного права: `{reminders[] (наступившие и не скрытые), overdue, today}`. Веб опрашивает раз в минуту. |
| POST | `/tasks/:id/dismiss-reminder` | Скрыть напоминание (только исполнитель); задача остаётся открытой. |

## Импорт клиентов

Права: `crm.client.import` и `crm.client.create`. Файл читает браузер; API получает строки, где колонки уже
сопоставлены с полями: `{n, values: {field: "текст"}}` (`n` — номер строки в файле для отчёта). Поля компаний:
`name, legalName, taxId, kind, industry, website, email, phone, address, description, currency, paymentTermsDays, tags, owner`;
контактов: `fullName, lastName, firstName, middleName, email, phone, position, birthday, company, companyRole, description,
consentMarketing, tags, owner`; дополнительные поля — `cf.<key>`. Даты: `ДД.ММ.РРРР` или `РРРР-ММ-ДД`; да/нет: `так/ні,
yes/no, 1/0`; теги через запятую; `owner` — e-mail или имя сотрудника.

| Метод | Путь | Описание |
|---|---|---|
| POST | `/imports/preview` | `{entity: company\|contact, duplicates: skip\|update\|create, tagIds?, ownerId?, createCompanies?, rows[≤500]}` → `{results: [{n, status: created\|updated\|skipped\|failed, errors?, duplicateOf?}]}`. Ничего не записывает. |
| POST | `/imports` | Те же настройки + `{fileName, totalRows, mapping?}` → задание импорта (`status: running`). |
| POST | `/imports/:id/rows` | `{rows[≤500]}` → результаты по строкам. Каждая строка выполняется в своей точке сохранения: ошибка одной строки не отменяет другие. Продолжать может только автор задания. |
| POST | `/imports/:id/finish` | Завершить: итоги `created/updated/skipped/failed` и первые 500 ошибок. |
| GET | `/imports`, `/imports/:id` | История (последние 50) и одно задание. |
| POST | `/imports/:id/undo` | Мягко удалить записи, созданные импортом (и компании, созданные для контактов); обновлённые записи не откатываются. |

## Каталог и склад

Права: `catalog.product.read` (просмотр каталога), `catalog.product.manage` (товары, категории, единицы),
`catalog.cost.read` (закупочные цены — без него поля `costPrice`, `unitCost`, `totalCost` не возвращаются),
`inventory.stock.read` (склады, остатки, документы, движения), `inventory.document.post`, `inventory.document.cancel`,
`inventory.warehouse.manage` (склады и минимальные остатки). Количества — числа или строки с `,`/`.`, до 4 знаков.

| Метод | Путь | Описание |
|---|---|---|
| GET / POST | `/units` | Единицы измерения `{code, name, isFractional}`; в списке — `usage`. |
| PATCH / DELETE | `/units/:id` | Удалить нельзя, если единица используется (`unit_in_use`). |
| GET / POST | `/product-categories` | Дерево категорий `{name, parentId?, sortOrder?}`; в списке — `productCount`. |
| PATCH / DELETE | `/product-categories/:id` | Проверка циклов; при удалении подкатегории поднимаются на уровень выше, товары остаются без категории. |
| GET | `/products?q=&categoryId=&kind=goods\|service&active=true\|false\|all&stock=in\|out\|low&warehouseId=&sort=name\|-name\|created\|-created\|price\|-price&page=&limit=` | Поиск по названию, бренду, артикулу, штрихкоду и названию варианта; категория — вместе с подкатегориями. В строке — варианты с остатками, `low`, `onHand`. |
| POST | `/products` | `{kind, name, categoryId?, unitId?, brand?, vatRate: 20\|14\|7\|0\|null, currency?, tracking: none\|lot\|serial, shelfLifeDays?, description?, variants: [{name?, sku?, barcode?, price, costPrice?, isActive?}] (1–100)}`. |
| GET / PATCH / DELETE | `/products/:id` | PATCH синхронизирует варианты (с `id` — изменить, без — добавить, отсутствующие — удалить, если нет остатка). После первых движений нельзя менять учёт (`tracking_locked`) и переводить на целые единицы (`unit_locked`). Удаление — только без остатков. |
| GET | `/products/:id/stock` | `{levels[], lots[] (с остатком, по сроку годности), serials[] (на складе)}`. |
| GET / POST | `/warehouses` | Склады `{name, code?, branchId?, address?, isDefault?, isActive?, allowNegativeStock?}`; в списке — `positions`. |
| PATCH | `/warehouses/:id` | Основной склад всегда один; закрыть склад с остатками нельзя. |
| PATCH | `/stock-levels/:warehouseId/:variantId` | `{minQty}` — минимальный остаток («мало на складе»). |
| GET | `/stock-movements?productId=&variantId=&warehouseId=&page=&limit=` | Журнал движения (только добавление; отмена документа — обратные записи). |
| GET | `/stock-documents?kind=receipt\|write_off\|transfer\|count\|shipment\|return&warehouseId=&variantId=&page=&limit=` | Документы с количеством строк, суммой и авторами. |
| POST | `/stock-documents` | `{kind: receipt\|write_off\|transfer\|count, warehouseId, toWarehouseId? (перемещение), supplierId?, docDate?, supplierRef?, comment?, currency?, lines: [{variantId, qty, unitCost?, lotNumber?, manufacturedOn?, expiresOn?, lotId?, serials?}]}`. Проводится сразу. Приход партийного товара требует `lotNumber`; списание/перемещение без `lotId` берёт партии по сроку годности; инвентаризация задаёт фактическое количество (для партий — с `lotId`). Ошибки строк: `{code, details: {line, available?, serial?}}`, например `insufficient_stock`, `serial_not_in_stock`, `serials_count`. |
| GET | `/stock-documents/:id` | Документ со строками, партиями, серийными номерами и изменением при инвентаризации. |
| POST | `/stock-documents/:id/cancel` | Отмена обратными движениями; не выполняется, если товар уже ушёл (`insufficient_stock`). |

## Прайс-листы и цены клиентов

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/price-lists` | 🏢 (`catalog.product.read`) | Список с `itemCount`, `companyCount`. |
| GET | `/price-lists/:id` | 🏢 (`catalog.product.read`) | Прайс-лист и `items[{variantId, productName, variantName, sku, basePrice, minQty, price}]`. |
| POST | `/price-lists` | 🏢 (`catalog.pricelist.manage`) | `{name, currency?, baseDiscountPct (−100…100; для товаров не из списка, минус — наценка), validFrom?, validTo?, isActive, comment?}`. |
| PATCH | `/price-lists/:id` | 🏢 (`catalog.pricelist.manage`) | Валюту изменить нельзя. |
| DELETE | `/price-lists/:id` | 🏢 (`catalog.pricelist.manage`) | Компании переходят на базовые цены. |
| PUT | `/price-lists/:id/items` | 🏢 (`catalog.pricelist.manage`) | `{items[{variantId, minQty=1, price}]}` — заменяет все цены; несколько строк одного товара = ступени по количеству. |
| POST | `/prices/quote` | 🏢 (`catalog.product.read`) | `{companyId?, currency?, items[{variantId, qty}]}` → `[{unitPrice, basePrice, discountPct, source: base\|list\|adjusted, minQty, priceList}]`. |

Компания: `priceListId`, `defaultDiscountPct`. В заказе строка без `unitPrice` / `discountPct` получает цену клиента
(действующий прайс-лист в валюте заказа: самая большая ступень с `minQty ≤ qty`, иначе базовая цена ± процент
прайс-листа) и персональную скидку компании.

## Договоры и расчёты с клиентами

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/contracts?companyId=&q=&state=in_force\|expiring\|expired\|draft\|terminated&page=&limit=` | 🏢 (`crm.client.read`) | У каждого `state`: in_force, not_started, expired, draft, terminated. |
| GET | `/contracts/:id` | 🏢 (`crm.client.read`) | + `orderCount`, `invoiceCount`. |
| POST | `/contracts` | 🏢 (`crm.contract.manage`) | `{companyId, number, title?, status: draft\|active\|terminated, signedOn?, validFrom? (сегодня), validTo?, paymentTermsDays?, creditLimit?, priceListId?, comment?, ownerId?}`. Пустые условия = условия компании. |
| PATCH | `/contracts/:id` | 🏢 (`crm.contract.manage`) | |
| DELETE | `/contracts/:id` | 🏢 (`crm.contract.manage`) | Только без заказов и счетов (`contract_in_use`). |
| GET | `/receivables?q=&overdue=true&page=&limit=` | 🏢 (`finance.invoice.read`) | Долги по компаниям: `balance` (минус — предоплата), `overdue`, `aging{notDue,d1_30,d31_60,d61_90,d90plus}`, `creditLimit`; `totals{debt,prepaid,overdue}`. |
| GET | `/companies/:id/balance` | 🏢 (`finance.invoice.read`) | Баланс, просрочка, `openOrders` (подтверждённые без счёта), `creditLimit`, `available`, действующий договор. |
| GET | `/companies/:id/statement?from=&to=` | 🏢 (`finance.invoice.read`) | Акт сверки: `opening`, `lines[{date, kind: invoice\|payment\|refund\|return, number, debit, credit}]`, `closing`. |

Долг = счета (кроме анулированных) − оплаты + возвраты денег − возвраты товара после выставления счёта; только в базовой
валюте. Компания: `creditLimit`, `isBlocked`, `blockReason`, `blockOnOverdue` (менять — `finance.credit.manage`).
`POST /orders/:id/confirm` и `/ship` (из «нового») проверяют кредит: 409 `credit_limit_exceeded {limit, exposure}`,
`company_blocked {reason}`, `company_overdue {overdue}`, в `details.canOverride` — можно ли повторить с `{override: true}`.
Заказ и счёт: `contractId` (по умолчанию — действующий договор компании, `null` — без договора).

## Интернет-магазины (OpenCart)

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/integrations` | 🏢 (`integration.shop.manage`) | Подключённые магазины: склад, прайс-лист, ответственный, `keyPrefix`, `lastFeedAt`, `lastOrderAt`, `lastError`, `ordersCount`. |
| GET | `/integrations/:id` | 🏢 (`integration.shop.manage`) | |
| POST | `/integrations` | 🏢 (`integration.shop.manage`) | `{name, shopUrl?, warehouseId, priceListId?, memberId? (я)}` → + `apiKey` (показывается один раз). |
| PATCH | `/integrations/:id` | 🏢 (`integration.shop.manage`) | + `isActive`. |
| POST | `/integrations/:id/key` | 🏢 (`integration.shop.manage`) | Новый ключ (+ `apiKey`); старый сразу перестаёт работать. |
| DELETE | `/integrations/:id` | 🏢 (`integration.shop.manage`) | Заказы остаются, теряют только связь с магазином. |
| GET | `/shop/ping` | 🔑 ключ магазина | Проверка связи. |
| GET | `/shop/feed?page=&limit= (≤5000)` | 🔑 ключ магазина | `{warehouse, priceList, total, items[{sku, name, kind, price, currency, stock (null у услуг), active}]}` по артикулу. Цена — из прайс-листа подключения (ступень «от 1» или общий %) или базовая, с ПДВ; `stock` — на складе минус резерв. |
| POST | `/shop/orders` | 🔑 ключ магазина | `{externalId, number?, currency, customer{firstName, lastName, email, phone}, deliveryAddress?, comment?, items[{sku, name?, qty, unitPrice}]}` → `{orderId, number, created}`. Повтор с тем же `externalId` → `created: false`. Неизвестные артикулы — 400 `shop_sku_unknown {skus}`. |

Ключ магазина передаётся в заголовке `X-Api-Key` (формат `andq_…`, хранится только SHA-256). Запросы магазина
выполняются в его организации от имени ответственного сотрудника; лимит — 120 запросов в минуту. Ошибка приёма
заказа запоминается в `lastError`. Заказ: `source` (`manual` | `opencart`), `externalNumber` — номер в магазине.

## Вебхуки

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/webhooks/events` | 🏢 (`integration.webhook.manage`) | Список событий. |
| GET | `/webhooks` | 🏢 (`integration.webhook.manage`) | Адреса: `events`, `isActive`, `failureCount`, `disabledReason`, `week{delivered,failed,pending}`. |
| POST | `/webhooks` | 🏢 (`integration.webhook.manage`) | `{url, description?, events: ['order.created' \| 'order.*' \| '*']}` → + `secret` (один раз). |
| PATCH | `/webhooks/:id` | 🏢 (`integration.webhook.manage`) | `{url?, description?, events?, isActive?}`; включение сбрасывает счётчик неудач. |
| POST | `/webhooks/:id/secret` | 🏢 (`integration.webhook.manage`) | Новый секрет (+ `secret`). |
| POST | `/webhooks/:id/test` | 🏢 (`integration.webhook.manage`) | Ставит в очередь событие `webhook.test`. |
| GET | `/webhooks/:id/deliveries?status=&limit=` | 🏢 (`integration.webhook.manage`) | Последние отправки с телом, ответом и ошибкой. |
| POST | `/webhooks/deliveries/:id/retry` | 🏢 (`integration.webhook.manage`) | Повтор неудачной отправки. |
| DELETE | `/webhooks/:id` | 🏢 (`integration.webhook.manage`) | |

Тело события: `{id, type, occurredAt, organizationId, entity{type,id}, actor{memberId}, data (изменения), object
(запись как в GET API, для удалений — null)}`. Подпись: `X-Andq-Signature: sha256=<hex HMAC-SHA256(secret,
"<X-Andq-Timestamp>.<тело>")>`; проверяйте её и отбрасывайте запросы со временем старше 5 минут. Успех — ответ 2xx за
10 секунд. Одно событие может прийти повторно (сеть) — используйте `X-Andq-Event-Id` для защиты от дублей.

## Онлайн-оплата (LiqPay, monobank)

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/payment-providers` | 🏢 (`finance.provider.manage`) | Подключённые сервисы (без секретов). |
| PUT | `/payment-providers` | 🏢 (`finance.provider.manage`) | `{kind: 'liqpay', publicKey, privateKey?, isTest, isActive}` или `{kind: 'monobank', token?, isActive}`; пустой секрет — оставить прежний. Токен monobank проверяется сразу (`provider_token_invalid`, `provider_unreachable`). |
| DELETE | `/payment-providers/:kind` | 🏢 (`finance.provider.manage`) | |
| GET | `/payment-providers/available` | 🏢 (`finance.invoice.read`) | Какие сервисы включены: `[{kind, isTest}]`. |
| GET | `/invoices/:id/online-payments` | 🏢 (`finance.invoice.read`) | Ссылки на оплату: `status`, `url`, `paymentId`, `error`. |
| POST | `/invoices/:id/online-payments` | 🏢 (`finance.invoice.manage`) | `{provider}` → ссылка на сумму к оплате. `invoice_paid`, `invoice_void`, `provider_not_connected`, `provider_currency_unsupported`. |
| POST | `/payments/liqpay/callback` | 🌐 подпись LiqPay | Форма `data`, `signature` (server_url). |
| POST | `/payments/monobank/callback/:id` | 🌐 подпись monobank | Тело как прислал банк, заголовок `X-Sign`. |
| GET | `/payments/return` | 🌐 | Страница «Дякуємо» после оплаты. |

## Доставка (Нова пошта, Укрпошта)

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/shipping-carriers` | 🏢 (`integration.carrier.manage`) | Подключённые службы (без ключа): отправитель, город и отделение отправки, `ready`. |
| PUT | `/shipping-carriers` | 🏢 (`integration.carrier.manage`) | `{kind: 'novaposhta', apiKey?, isActive, senderRef?, contactRef?, senderPhone?, city?: {ref, name}, warehouse?: {ref, name}, defaultPayer, defaultDescription?, defaultWeight?}` или `{kind: 'ukrposhta', bearerEcom?, counterpartyToken?, bearerTracking?, senderUuid?, isActive, defaultPayer, …}`; пустой ключ/токен — оставить прежний. Новые ключи проверяются сразу (`carrier_key_required`, `carrier_key_invalid`, `carrier_unreachable`, `carrier_no_sender`). |
| DELETE | `/shipping-carriers/:kind` | 🏢 (`integration.carrier.manage`) | |
| GET | `/shipping-carriers/novaposhta/senders` | 🏢 (`integration.carrier.manage`) | Отправители кабинета и их контактные лица. |
| GET | `/shipping-carriers/available` | 🏢 (`sales.order.read`) | Готовые к работе службы и значения по умолчанию. |
| GET | `/shipping/novaposhta/cities?q=` | 🏢 (`sales.order.ship` или `integration.carrier.manage`) | Поиск города: `[{ref, name, hint}]`. |
| GET | `/shipping/novaposhta/warehouses?cityRef=&q=` | то же | Отделения и поштоматы: `[{ref, name, number, postomat}]`. |
| GET | `/orders/:id/shipments` | 🏢 (`sales.order.read`) | Накладные заказа. |
| POST | `/orders/:id/shipments` | 🏢 (`sales.order.ship`) | `{carrier: 'novaposhta'\|'ukrposhta', lastName, firstName, middleName?, phone, city: {ref, name}, warehouse: {ref, name, postomat}` (Нова пошта) или `postcode, cityName?, length` (Укрпошта)`, payer: 'sender'\|'recipient', weight, seats?, declaredValue?, codAmount?, description, length?, width?, height?}` → накладная (`number`, `deliveryCost`, `estimatedDelivery`, `trackingUrl`). `carrier_not_configured`, `carrier_rejected` (+ текст НП в `details.detail`). |
| GET | `/shipments/:id` | 🏢 (`sales.order.read`) | |
| POST | `/shipments/:id/refresh` | 🏢 (`sales.order.read`) | Запросить статус сейчас. |
| POST | `/shipments/:id/cancel` | 🏢 (`sales.order.ship`) | Удалить ещё не отправленную ТТН (`shipment_not_cancelable`). |

## Телефония (Binotel, Ringostat)

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/telephony/providers` | 🏢 (`integration.telephony.manage`) | Подключённые АТС (без ключей): `isActive`, `missedTasks`, `projectId`, `webhookUrl` — секретный адрес для уведомлений АТС. |
| PUT | `/telephony/providers` | 🏢 (`integration.telephony.manage`) | `{kind: 'binotel', key?, secret?, isActive, missedTasks}` или `{kind: 'ringostat', authKey?, projectId?, isActive, missedTasks}`; пустой ключ — оставить прежний. Ключ Binotel проверяется сразу (`pbx_key_required`, `pbx_key_invalid`, `pbx_unreachable`, `project_id_invalid`). |
| DELETE | `/telephony/providers/:kind` | 🏢 (`integration.telephony.manage`) | Журнал звонков остаётся. |
| GET | `/telephony/extensions` | 🏢 (`integration.telephony.manage`) | Активные сотрудники и их внутренние номера. |
| PUT | `/telephony/extensions` | 🏢 (`integration.telephony.manage`) | `{items: [{memberId, extension \| null}]}` (`extension_duplicate`). |
| GET | `/telephony/available` | 🏢 | `{providers: [...], extension}` — подключена ли телефония и номер текущего сотрудника. |
| GET | `/calls?status=&direction=&memberId=&q=&page=&limit=` | 🏢 (`crm.client.read`) | Журнал звонков: `{id, provider, direction, status: ringing\|answered\|missed\|no_answer, phone, member, contact, company, startedAt, waitSec, talkSec, hasRecording, taskId}`. |
| GET | `/calls/ringing` | 🏢 (`crm.client.read`) | Входящие, которые звонят сейчас на линии сотрудника или без линии (для всплывающей карточки). |
| POST | `/calls` | 🏢 (`crm.client.read`) | `{phone, contactId?, companyId?}` — звонок через АТС: сначала сотруднику, потом клиенту (`pbx_not_connected`, `extension_not_set`, `pbx_rejected`). |
| GET | `/calls/:id` | 🏢 (`crm.client.read`) | |
| GET | `/calls/:id/recording` | 🏢 (`crm.client.read`) | `{url}` — ссылка на запись (у Binotel временная, запрашивается сейчас); `recording_not_found`. |
| POST | `/telephony/webhook/:token` | 🌐 | Уведомления АТС. Binotel: form-поля `requestType` (`receivedTheCall`, `answeredTheCall`, `apiCallCompleted` с `callDetails[…]`). Ringostat: JSON `{event: start\|end, call_id: $cdr_id, type: $call_type, caller: $caller, callee: $dst, status: $disposition, duration: $billsec, record: $recording_wav, employee: $staffid, date: $calldate}`. Неизвестный токен — 404. |

## Автоматизация

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/automation-rules` | 🏢 (`automation.rule.manage`) | Правила: `{id, name, event, conditions, title, description, assignee, memberId, dueInHours, priority, isActive, runs, lastRunAt, lastError, lastErrorAt}`. |
| POST | `/automation-rules` | 🏢 (`automation.rule.manage`) | `{name, event, conditions?: {pipelineId?, stageId?, minAmount?, shipmentStatus?}, title, description?, assignee: owner\|actor\|member, memberId?, dueInHours?, priority, isActive}`. `event` — одно из `AUTOMATION_EVENTS` (`packages/shared/src/automation.ts`); условия, не подходящие к событию, отбрасываются. |
| GET | `/automation-rules/:id` | 🏢 (`automation.rule.manage`) | |
| PATCH | `/automation-rules/:id` | 🏢 (`automation.rule.manage`) | Любые поля; включение сбрасывает `lastError`. |
| DELETE | `/automation-rules/:id` | 🏢 (`automation.rule.manage`) | Созданные задачи остаются. |

## Бухучёт

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/accounting/entities` | 🏢 (`accounting.journal.read`) | Юрлица и включён ли учёт. |
| POST | `/accounting/entities/:id/enable` | 🏢 (`accounting.journal.manage`) | Создать план счетов из шаблона страны (`accounting_enabled`, `coa_template_missing`). |
| GET | `/accounting/entities/:id/accounts` | 🏢 (`accounting.journal.read`) | План счетов: `{id, code, name, parentId, kind, isPostable, isSystem, isActive, hasEntries}`. |
| POST | `/accounting/entities/:id/accounts` | 🏢 (`accounting.journal.manage`) | Субсчёт `{parentId, code: '311.1', name}` (`account_code_invalid`, `account_code_taken`, `account_has_entries`). |
| PATCH | `/accounting/accounts/:id` | 🏢 (`accounting.journal.manage`) | `{name?, isActive?}`; название счетов шаблона не меняется (`account_system`). |
| GET | `/accounting/journal?legalEntityId=&from=&to=&accountId=&page=&limit=` | 🏢 (`accounting.journal.read`) | Операции со строками. |
| POST | `/accounting/journal` | 🏢 (`accounting.journal.manage`) | `{legalEntityId, date, description, lines: [{accountId, debit, credit, companyId?, memo?}]}` — Дт = Кт (`entry_unbalanced`, `account_not_postable`, `period_closed`). |
| GET | `/accounting/journal/:id` | 🏢 (`accounting.journal.read`) | |
| POST | `/accounting/journal/:id/reverse` | 🏢 (`accounting.journal.manage`) | Сторно `{date?}` (по умолчанию сегодня): `entry_reversed`, `entry_is_reversal`, `period_closed`. |
| GET | `/accounting/trial-balance?legalEntityId=&from=&to=` | 🏢 (`accounting.journal.read`) | Оборотно-сальдовая ведомость: `rows[{code, name, isGroup, opening, turnover, closing}]` (`{debit, credit}`), `totals`. |
| GET | `/accounting/account-card?legalEntityId=&accountId=&from=&to=` | 🏢 (`accounting.journal.read`) | Карточка счёта: `opening`, `items[{date, number, description, contra, debit, credit, balance}]`, `closing` (знак: + Дт, − Кт). |
| GET | `/accounting/entities/:id/periods` | 🏢 (`accounting.journal.read`) | Месяцы и их статус. |
| PUT | `/accounting/periods` | 🏢 (`accounting.period.manage`) | `{legalEntityId, month: 'YYYY-MM', status: open\|closed}`. |
| GET | `/accounting/entities/:id/postings` | 🏢 (`accounting.journal.read`) | Автопроводки: `{isEnabled, startDate, accounts: {receivable, revenueGoods, revenueServices, vat, cogs, inventory, bank, cash}, lastError, lastErrorAt, pending}` (коды счетов). |
| PUT | `/accounting/entities/:id/postings` | 🏢 (`accounting.journal.manage`) | `{isEnabled, startDate, accounts}`; счёт должен существовать, быть рабочим и не групповым (`validation_failed` с `account_not_found` / `account_not_postable` / `account_inactive`). |
| POST | `/accounting/entities/:id/postings/sync` | 🏢 (`accounting.journal.manage`) | Провести документы с даты начала, у которых ещё нет проводки: `{posted, failed[{label, error}]}` (`postings_disabled`). |
| GET | `/accounting/entities/:id/vat` | 🏢 (`accounting.journal.read`) | ПДВ: `{vatPayer, isEnabled, startDate, lastError, lastErrorAt}`. |
| PUT | `/accounting/entities/:id/vat` | 🏢 (`accounting.vat.manage`) | `{isEnabled, startDate}` (`not_vat_payer`). |
| POST | `/accounting/entities/:id/vat/sync` | 🏢 (`accounting.vat.manage`) | Составить пропущенные ПН/РК с даты начала: `{created}` (`vat_disabled`). |
| GET | `/accounting/tax-invoices?legalEntityId=&month=YYYY-MM&status=` | 🏢 (`accounting.journal.read`) | Реестр: `items[{kind: tax_invoice\|adjustment, number, issueDate, firstEvent, buyer, total, baseAmount, vatAmount, lines, deadline, overdue, status, registrationNo}]`, `summary{invoices, adjustments, liabilities, unregistered}`. |
| GET | `/accounting/tax-invoices/due` | 🏢 (`accounting.journal.read`) | Незарегистрированные, срок которых истёк или наступит в ближайшие 3 дня. |
| GET | `/accounting/tax-invoices/:id` | 🏢 (`accounting.journal.read`) | Документ + `seller`, `corrects`. |
| POST | `/accounting/tax-invoices/:id/register` | 🏢 (`accounting.vat.manage`) | `{registrationNo, registeredOn}` (`tax_invoice_registered`, `registration_date_invalid`). |
| POST | `/accounting/tax-invoices/:id/cancel` | 🏢 (`accounting.vat.manage`) | `{reason}` — только черновик (`tax_invoice_has_adjustments`). |

## Заказы и возвраты

Права: `sales.order.read`, `sales.order.manage` (создание, изменение, подтверждение, выполнение, отмена),
`sales.order.ship` (отгрузка — списывает товар со склада), `sales.return.manage`. Цены — с ПДВ; ПДВ строки
`= сумма × ставка / (100 + ставка)`; скидка — процент от строки. Все суммы считает сервер.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/orders?q=&status=new\|confirmed\|shipped\|completed\|canceled\|open&companyId=&contactId=&dealId=&ownerId=me\|<id>&from=&to=&page=&limit=` | Поиск по номеру, клиенту, названию и артикулу позиции. |
| POST | `/orders` | `{companyId?, contactId?, dealId?, warehouseId? (по умолчанию основной), ownerId?, currency?, deliveryAddress?, comment?, items: [{variantId, qty, unitPrice? (по умолчанию цена варианта), discountPct?}]}`. |
| GET | `/orders/:id` | Заказ с позициями (до отгрузки — с остатком и резервом), историей статусов, возвратами и документом отгрузки. |
| PATCH | `/orders/:id` | Только в статусах `new` и `confirmed`; при подтверждённом заказе резерв пересчитывается. |
| POST | `/orders/:id/confirm` | Резервирует товар; `insufficient_stock {line, available}`, если свободного остатка (остаток − резерв) мало и склад не разрешает минус. |
| POST | `/orders/:id/ship` | `{items?: [{itemId, lotId?, serials?}]}` — для серийных товаров серийные номера обязательны, партия по умолчанию — по сроку годности. Создаёт складской документ `shipment` (отменить его через склад нельзя — `stock_document_of_order`). Новый заказ подтверждается автоматически. |
| POST | `/orders/:id/complete` | `shipped → completed`. |
| POST | `/orders/:id/cancel` | `{reason?}`; только до отгрузки, резерв снимается. |
| POST | `/orders/:id/returns` | `{warehouseId?, reason?, items: [{itemId, qty, restock?, serials?}]}` — не больше отгруженного минус возвращённое (`return_exceeds_shipped`); товар возвращается в те же партии и серийные номера (`serial_not_sold`, если номер не из этого заказа). Сумма возврата — пропорционально сумме строки. |

## Счета и платежи

Права: `finance.invoice.read` (счета и журнал платежей), `finance.invoice.manage`, `finance.payment.create`,
`finance.payment.delete`. Цены строк — с ПДВ, как в заказах.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/invoices?q=&status=issued\|partially_paid\|paid\|void\|unpaid\|overdue&companyId=&contactId=&orderId=&page=&limit=` | Плюс `sums {total, paid}` по всей выборке (без анулированных). |
| POST | `/invoices` | Из заказа `{orderId, issueDate?, dueDate?, comment?, legalEntityId?}` (строки копируются за вычетом возвращённого; `order_already_invoiced`, если уже есть действующий счёт) или вручную `{companyId?, contactId?, currency?, items: [{variantId?, description, unit?, qty, unitPrice, discountPct?, vatRate?}], …}`. Срок оплаты по умолчанию — дата + отсрочка компании; продавец — основная юрособа. |
| GET | `/invoices/:id` | Со строками, оплатами, реквизитами продавца (`seller`) и покупателя (`buyer`). |
| PATCH | `/invoices/:id` | Даты, комментарий, покупатель; строки — только пока нет оплат (`invoice_has_payments`). |
| POST | `/invoices/:id/void` | `{reason?}`; только без оплат. |
| GET | `/payments?direction=in\|out&companyId=&from=&to=&page=&limit=` | Журнал платежей. |
| POST | `/payments` | `{invoiceId \| returnId, method: bank_transfer\|cash\|card\|online\|other, amount, paidOn?, reference?, comment?}` — оплата счёта (не больше остатка, `payment_exceeds_due {due}`) или возврат денег по возврату товара. |
| DELETE | `/payments/:id` | Остаток и статус счёта пересчитываются. |

В заказе (`GET /orders`, `/orders/:id`): `invoiced`, `paid`, `paymentStatus: unpaid|partially_paid|paid`, список `invoices`, у возвратов — `refunded`.

## Главная панель

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/dashboard?period=today\|7d\|30d\|month\|quarter\|year` | 🏢 | KPI за период (по умолчанию `30d`). Блоки есть только при праве модуля: `sales` (`sales.order.read`: `orders, revenue, avgOrder, prevOrders, prevRevenue, open{new,confirmed,shipped}, bucket: day\|week\|month, series[{bucket, revenue, orders}], top[{name, variantId, qty, amount}]`), `deals` (`crm.deal.read`, с учётом области: `open, openAmount, won, wonAmount, lost, created, winRate`), `clients` (`crm.client.read`), `tasks` (`task.task.read`, задачи текущего сотрудника), `finance` (`finance.invoice.read`: `receivable, unpaid, overdueAmount, overdue, received, refunded`), `inventory` (`inventory.stock.read`; `value` — только с `catalog.cost.read`), `team` (`team.member.read`). Суммы — в базовой валюте (`currency`), периоды — в часовом поясе организации; `prev*` — предыдущий период той же длины. |

## Роли и права

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/permissions` | 🏢 (`team.role.read`) | Каталог прав. |
| GET | `/roles` | 🏢 (`team.role.read`) | Роли с правами и числом сотрудников. |
| GET | `/roles/:id` | 🏢 (`team.role.read`) | |
| POST | `/roles` | 🏢 (`team.role.manage`) | `{name, description?, permissions[], scopes?: {code: "own"\|"department"\|"branch"\|"all"}}`. В ответе ролей есть `scopes` для прав с областью видимости. |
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

| GET | `/openapi.json` | 🌐 | Спецификация OpenAPI 3.1, генерируется из маршрутов и схем валидации. |
| GET | `/api/docs/` (без `/api/v1`) | 🌐 | Интерактивная документация Swagger UI. |

## Аналитика

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/analytics/sales?from=&to=&groupBy=period\|manager\|company\|product\|category&bucket=day\|week\|month` | 🏢 (`sales.order.read`) | Отгруженные заказы за вычетом возвратов, в базовой валюте: `totals{orders, qty, revenue, net, cost?, margin?, marginPct?}`, `previous` (тот же интервал раньше), `rows[{key, label, …totals, share}]`. `cost`/`margin` — только с `catalog.cost.read` (`withCost`). Период ≤ 3 лет (`period_invalid`, `period_too_long`). |
| GET | `/analytics/team?from=&to=` | 🔑 (все; всю команду — `analytics.team.read`) | KPI по сотрудникам: `rows[{memberId, name, active, sales?{orders, revenue, margin?}, deals?{created, won, wonAmount, lost, open, winRate}, tasks?{done, overdue, onTimePct}, calls?{outgoing, answered, missed, talkMin}, newClients?}]`, `all`, `withCost`. |
| GET | `/analytics/clients?from=&to=` | 🏢 (`sales.order.read` + `crm.client.read`) | `summary{clients, revenue, new, returning, newRevenue, lapsed, abc{A,B,C}, segments}`, `rows[{key, type, id, name, orders, revenue, avgOrder, share, firstOn, lastOn, daysSinceLast, abc, rfm{r,f,m}, segment, isNew}]`, `lapsed[{…, lastOn, ordersEver, revenueEver}]`. |
| GET | `/analytics/stock?from=&to=&warehouseId=` | 🏢 (`inventory.stock.read`) | Товары в наличии и скорость продаж: `summary{inStock, units, value?, out, low, dead, deadValue?}`, `rows[{variantId, productId, name, sku, unit, category, onHand, reserved, minQty, sold, perDay, coverDays, turnover, lastSale, status: out\|low\|dead\|ok, value?}]`; стоимость — с `catalog.cost.read`. |

## Тариф и платформа

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/billing` | 🏢 (`org.settings.read`) | `subscription{status: trial\|active\|past_due\|canceled, period: month\|year, paidUntil, plan}` или `null` (без тарифа — всё доступно), `features[]`, `usage{members, maxMembers}`, `plans[]` — публичные активные тарифы. |
| GET | `/me` | 🔑 | Дополнительно: `user.platformAdmin`, `current.features[]`. |
| GET/POST | `/platform/plans` | 👑 | Тарифы со счётчиком `subscribers`. Создание: `{code, name, description?, currency, priceMonth, priceYear?, features[], maxMembers?, trialDays, isPublic, isActive, isDefault, sort}`; `plan_code_taken`. |
| PATCH/DELETE | `/platform/plans/:id` | 👑 | Изменение (код неизменен); удалить можно только тариф без организаций (`plan_in_use`). Тариф по умолчанию один и активный (`default_plan_inactive`). |
| GET | `/platform/organizations?search=&status=&limit=&offset=` | 👑 | `{total, items[{id, name, slug, status, createdAt, members, ownerEmail, subscription{planId, planName, status, period, paidUntil}\|null}]}`. |
| PUT/DELETE | `/platform/organizations/:id/subscription` | 👑 | Назначить тариф `{planId, status, period, paidUntil?}` / снять (организации снова доступно всё). |
| GET | `/platform/log?organizationId=` | 👑 | Последние 100 действий админов платформы. |

| POST | `/billing/invoices` | 🏢 (`org.settings.update`) | Счёт за подписку `{planId, period}` → счёт с `seller`; `plan_no_yearly_price`, `plan_is_free`. Работает и в режиме «лише перегляд». |
| GET | `/billing/invoices/:id` | 🏢 (`org.settings.read`) | Счёт для печати: `{number, planName, period, periodFrom, periodTo, amount, currency, status: issued\|paid\|canceled, issuedOn, dueOn, paidOn, organization, seller{…}}`. `GET /billing` также отдаёт `invoices[]` и `status` организации. |
| POST | `/billing/invoices/:id/cancel` | 🏢 (`org.settings.update`) | Отменить неоплаченный (`invoice_not_open`). |
| GET | `/platform/invoices?status=&organizationId=` · `/platform/invoices/:id` | 👑 | Счета всех организаций. |
| POST | `/platform/organizations/:id/invoices` | 👑 | Выставить счёт организации. |
| POST | `/platform/invoices/:id/pay` · `/cancel` | 👑 | Оплата `{paidOn, note?}` продлевает подписку до `periodTo`. |
| PATCH | `/platform/organizations/:id` | 👑 | `{status: active\|suspended}` — режим «лише перегляд» вручную. |
| POST | `/platform/billing/check` | 👑 | Проверка просрочек сейчас: `{pastDue, suspended}`. |
| GET/PUT | `/platform/settings` | 👑 | `{seller{name, code, iban, bank, address, details}, invoiceDueDays, graceDays\|null}`. |

👑 — владелец платформы (`platform_admin_required`). Организация в режиме «лише перегляд»: изменения → `403 organization_suspended`. Модуль вне тарифа: `403 feature_not_in_plan`; лимит сотрудников: `409 plan_member_limit`.
