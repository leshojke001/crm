/**
 * Browser smoke test of the main stage-0 flows against a running stack.
 *   BASE_URL=http://localhost:5173 node apps/web/e2e/smoke.mjs
 * Requires Playwright with Chromium (npx playwright install chromium).
 * Creates real accounts in the target database — run it against dev/test only.
 * SMOKE_DATABASE_URL (optional, e.g. the API's DATABASE_URL) also checks the platform owner's panel.
 */
import { createRequire } from 'node:module';

// require() so that a globally installed Playwright (NODE_PATH) also works
const { chromium } = createRequire(import.meta.url)('playwright');
import { startFakeBinotel, startFakeNovaPoshta, startFakeUkrposhta, UP_SENDER } from './fake-carriers.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const SHOTS = process.env.SHOTS_DIR;
const stamp = Date.now();
const ownerEmail = `owner${stamp}@example.com`;
const empEmail = `emp${stamp}@example.com`;
const PASSWORD = 'Secret12345';
// Delivery and telephony steps: the API must be started with NOVAPOSHTA_API_URL=http://127.0.0.1:<port>/,
// UKRPOSHTA_API_URL=http://127.0.0.1:<port + 1>/ and BINOTEL_API_URL=http://127.0.0.1:<port + 2>/
const CARRIERS_PORT = process.env.FAKE_CARRIERS_PORT;
// Platform admin step: a database URL whose role may update platform.users (the API's own URL works).
const SMOKE_DB = process.env.SMOKE_DATABASE_URL;
const npServer = CARRIERS_PORT ? await startFakeNovaPoshta(Number(CARRIERS_PORT)) : null;
const upServer = CARRIERS_PORT ? await startFakeUkrposhta(Number(CARRIERS_PORT) + 1) : null;
const pbxServer = CARRIERS_PORT ? await startFakeBinotel(Number(CARRIERS_PORT) + 2) : null;

const browser = await chromium.launch();
const errors = [];
async function newPage(viewport = { width: 1360, height: 860 }) {
  const ctx = await browser.newContext({ viewport, locale: 'uk-UA' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  return p;
}
const shot = (p, name) => (SHOTS ? p.screenshot({ path: `${SHOTS}/${name}.png` }) : undefined);

try {
  const p = await newPage();
  // 1. register with a company
  await p.goto(`${BASE}/`);
  await p.waitForURL(/\/login/);
  await p.getByRole('link', { name: 'Створити акаунт' }).click();
  await p.getByLabel('Ваше імʼя').fill('Олексій Петренко');
  await p.getByLabel('Електронна пошта').fill(ownerEmail);
  await p.getByLabel(/^Пароль/).fill(PASSWORD);
  await p.getByLabel('Назва компанії').fill('ТОВ Ромашка');
  await p.getByRole('button', { name: 'Створити акаунт' }).click();
  await p.waitForSelector('text=Вітаємо, Олексій');
  await shot(p, '01-dashboard');

  // 2. invite an employee and take the link
  await p.getByRole('link', { name: 'Співробітники' }).first().click();
  await p.getByRole('button', { name: 'Запросити' }).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByLabel('Електронна пошта').fill(empEmail);
  await dlg.getByLabel(/Посада/).fill('Менеджер з продажу');
  await dlg.getByRole('button', { name: 'Запросити' }).click();
  const link = await dlg.getByLabel('Посилання-запрошення').inputValue();
  await shot(p, '02-invite');
  await p.keyboard.press('Escape');

  // 3. custom role
  await p.getByRole('link', { name: 'Ролі та доступ' }).first().click();
  await p.getByRole('button', { name: 'Нова роль' }).click();
  await p.getByRole('dialog').getByLabel('Назва ролі').fill('Відділ кадрів');
  await p.getByRole('dialog').getByLabel('Перегляд співробітників').check();
  await p.getByRole('dialog').getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h2:has-text("Відділ кадрів")');

  // 4. the employee accepts the invitation in another browser
  const e = await newPage({ width: 390, height: 800 });
  await e.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
  await e.waitForSelector('text=ТОВ Ромашка');
  await e.getByRole('link', { name: 'Створити акаунт' }).click();
  await e.getByLabel('Ваше імʼя').fill('Марія Коваль');
  await e.getByLabel(/^Пароль/).fill(PASSWORD);
  await e.getByRole('button', { name: 'Створити акаунт' }).click();
  await e.getByRole('button', { name: 'Прийняти запрошення' }).click();
await e.waitForSelector('text=Вітаємо, Марія');
  await shot(e, '03-employee-mobile');
  // employee has no access to the audit log and roles management
  await e.goto(`${BASE}/audit`);
  await e.waitForSelector('text=У вас немає прав на цю дію.');

  // 5. owner sees the new employee, disables her; her access ends immediately
  await p.getByRole('link', { name: 'Співробітники' }).first().click();
  await p.waitForSelector('text=Марія Коваль');
  await p.locator('li', { hasText: 'Марія Коваль' }).getByRole('button', { name: 'Редагувати' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Вимкнути доступ' }).click();
  await p.waitForSelector('text=Вимкнений');
  await e.goto(`${BASE}/`);
  await e.waitForURL(/\/onboarding/);

  // 6. company structure: legal entity with validated requisites, branch, department, assignment
  await p.getByRole('link', { name: 'Структура компанії' }).first().click();
  await p.getByRole('button', { name: 'Додати юрособу' }).click();
  let d = p.getByRole('dialog');
  await d.getByLabel('Повне найменування').fill('ТОВ «Ромашка»');
  await d.getByLabel(/Код ЄДРПОУ/).fill('12345670');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await d.getByText('Некоректний код ЄДРПОУ').waitFor();
  await d.getByLabel(/Код ЄДРПОУ/).fill('14360570');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Код ЄДРПОУ: 14360570');
  await p.getByRole('tab', { name: /Філії/ }).click();
  await p.getByRole('button', { name: 'Додати філію' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва', { exact: true }).fill('Головний офіс');
  await d.getByLabel('Юрособа').selectOption({ label: 'ТОВ «Ромашка»' });
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('li:has-text("Головний офіс")');
  await p.getByRole('tab', { name: /Відділи/ }).click();
  await p.getByRole('button', { name: 'Додати відділ' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва', { exact: true }).fill('Відділ продажів');
  await d.getByLabel('Філія').selectOption({ label: 'Головний офіс' });
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('li:has-text("Відділ продажів")');
  await shot(p, '05-structure');
  await p.getByRole('link', { name: 'Співробітники' }).first().click();
  await p.locator('li', { hasText: 'Олексій Петренко' }).getByRole('button', { name: 'Редагувати' }).click();
  await p.getByRole('dialog').getByLabel('Відділ').selectOption({ label: 'Відділ продажів' });
  await p.getByRole('dialog').getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Головний офіс / Відділ продажів');

  // 6b. clients: tag and custom field, company with validation, contact person, note and call, search
  await p.getByRole('link', { name: 'Клієнти' }).first().click();
  await p.waitForSelector('text=Компаній ще немає');
  await p.getByRole('button', { name: 'Теги та поля' }).click();
  await p.getByRole('button', { name: 'Новий тег' }).click();
  await p.getByRole('dialog').getByLabel('Назва тегу').fill('VIP');
  await p.getByRole('dialog').getByRole('button', { name: 'Зберегти' }).click();
  await p.getByRole('button', { name: 'Нове поле' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва поля').fill('Segment');
  await d.getByLabel('Тип').selectOption('select');
  await d.getByLabel('Варіанти').fill('Опт\nРоздріб');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('li:has-text("Segment")');
  await p.getByRole('link', { name: 'До списку клієнтів' }).click();
  await p.getByRole('button', { name: 'Нова компанія' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва компанії').fill('ТОВ Альфа Трейд');
  await d.getByLabel(/ЄДРПОУ \/ РНОКПП/).fill('12345670');
  await d.getByLabel('Телефон').fill('+380 44 222 33 44');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await d.getByText('Некоректний код ЄДРПОУ').waitFor();
  await d.getByLabel(/ЄДРПОУ \/ РНОКПП/).fill('14360570');
  await d.getByLabel(/Segment/).selectOption('Опт');
  await d.getByRole('button', { name: 'VIP' }).click();
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h1:has-text("ТОВ Альфа Трейд")');
  await p.locator('div.rounded-xl', { has: p.getByRole('heading', { name: 'Контактні особи' }) }).getByRole('button', { name: 'Додати', exact: true }).click(); // new contact person from the company card
  d = p.getByRole('dialog');
  await d.getByLabel(/Прізвище/).fill('Шевченко');
  await d.getByLabel(/Імʼя/).fill('Ірина');
  await d.getByLabel(/Роль у компанії/).fill('Директор');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('a:has-text("Шевченко Ірина")');
  await p.getByPlaceholder('Напишіть нотатку…').fill('Хочуть оптові ціни');
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Хочуть оптові ціни');
  await p.getByRole('tab', { name: 'Взаємодія' }).click();
  await p.getByLabel(/Тема/).fill('Обговорили знижку');
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Обговорили знижку');
  await shot(p, '06-company-card');
  await p.getByRole('link', { name: 'До списку клієнтів' }).click();
  await p.getByLabel('Пошук').fill('222 33');
  await p.waitForSelector('td:has-text("ТОВ Альфа Трейд")');
  await shot(p, '07-clients-list');

  // 6c. deals and tasks: create a deal for the company, move it, add a task with a reminder, lose the deal, finish the task
  await p.getByRole('link', { name: 'Угоди' }).first().click();
  await p.waitForSelector('section[aria-label="Кваліфікація"]');
  await p.getByRole('button', { name: 'Нова угода' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва угоди').fill('Поставка 100 шт');
  await d.getByLabel(/^Компанія/).fill('Альфа');
  await d.getByRole('option', { name: /ТОВ Альфа Трейд/ }).click();
  await d.getByLabel(/^Сума/).fill('abc');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await d.getByText('Введіть невідʼємну суму').waitFor();
  await d.getByLabel(/^Сума/).fill('125000,50');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h1:has-text("Поставка 100 шт")');
  await p.getByRole('button', { name: 'Пропозиція' }).click();
  await p.waitForSelector('text=Новий → Пропозиція');
  await p.getByRole('button', { name: 'Додати задачу' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Задача').fill('Надіслати КП');
  const past = new Date(Date.now() - 3600_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  await d.getByLabel(/^Термін/).fill(past);
  await d.getByLabel(/^Нагадати/).fill(past);
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('li:has-text("Надіслати КП")');
  await p.getByRole('button', { name: /Нагадування: 1, Прострочено: 1/ }).click();
  await p.waitForSelector('[role="dialog"] >> text=Надіслати КП');
  await p.keyboard.press('Escape');
  await shot(p, '08-deal-card');
  await p.getByRole('button', { name: 'Програна' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel(/Чому угоду програно/).fill('Обрали іншого постачальника');
  await d.getByRole('button', { name: 'Програна' }).click();
  await p.waitForSelector('text=Обрали іншого постачальника');
  await p.getByRole('link', { name: 'До угод' }).click();
  await p.waitForSelector('section[aria-label="Програно"] >> text=Поставка 100 шт');
  await shot(p, '09-deals-board');
  await p.getByRole('link', { name: 'Задачі' }).first().click();
  await p.locator('li', { hasText: 'Надіслати КП' }).getByRole('checkbox').click();
  await p.waitForSelector('text=Задач тут немає');

  // 6d. import companies from a CSV file: mapping is suggested, duplicates skipped, bad rows reported
  await p.getByRole('link', { name: 'Клієнти' }).first().click();
  await p.getByRole('button', { name: 'Імпорт' }).click();
  await p.getByLabel('Файл').setInputFiles({
    name: 'clients.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Назва;ЄДРПОУ;Телефон;Теги\nТОВ Бета;;+380 50 111 22 33;VIP\nТОВ Альфа Трейд;14360570;;\nX;;;\n'),
  });
  await p.waitForSelector('text=clients.csv');
  if ((await p.getByLabel('Назва', { exact: true }).inputValue()) !== 'name') throw new Error('column mapping was not suggested');
  await p.getByRole('button', { name: 'Перевірити' }).click();
  await p.waitForSelector('text=Нових: 1');
  await p.waitForSelector('text=Пропустити: 1');
  await p.waitForSelector('text=З помилками: 1');
  await p.getByRole('button', { name: 'Імпортувати 3 рядків' }).click();
  await p.waitForSelector('text=Імпорт завершено');
  await p.waitForSelector('text=Створено: 1');
  await shot(p, '10-import');
  await p.getByRole('link', { name: 'До клієнтів' }).click();
  await p.waitForSelector('td:has-text("ТОВ Бета")');

  // 6e. catalog and warehouse: product with lots, receipt from the product card, too-large write-off refused, write-off, stock on the card
  await p.getByRole('link', { name: 'Товари' }).first().click();
  await p.waitForSelector('text=Товарів ще немає');
  await p.getByRole('button', { name: 'Новий товар' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва', { exact: true }).fill('Кава зернова 1 кг');
  await d.getByLabel('Облік').selectOption('lot');
  await d.getByLabel(/^Ціна/).fill('450');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h1:has-text("Кава зернова 1 кг")');
  await p.getByRole('button', { name: 'Прихід' }).click();
  await p.waitForSelector('text=Новий документ: Прихід');
  await p.getByLabel(/^Кількість/).fill('10');
  await p.getByLabel(/^Ціна закупівлі/).fill('300');
  await p.getByRole('button', { name: 'Провести' }).click();
  await p.waitForSelector('text=Вкажіть партію');
  await p.getByLabel('Номер партії').fill('L-01');
  await p.getByLabel(/^Придатний до/).fill('2030-01-31');
  await p.getByRole('button', { name: 'Провести' }).click();
  await p.waitForSelector('h1:has-text("Прихід № 1")');
  await p.waitForSelector('text=3 000,00');
  await p.getByRole('link', { name: 'Склад' }).first().click();
  await p.getByLabel('Новий документ').selectOption('write_off');
  await p.waitForSelector('text=Новий документ: Списання');
  await p.getByLabel(/Товар/).fill('Кава');
  await p.getByRole('option', { name: /Кава зернова 1 кг/ }).click();
  await p.getByLabel(/^Кількість/).fill('15');
  await p.getByRole('button', { name: 'Провести' }).click();
  await p.waitForSelector('text=Рядок 1: Недостатньо залишку. (доступно: 10)');
  await p.getByLabel(/^Кількість/).fill('3');
  await p.getByRole('button', { name: 'Провести' }).click();
  await p.waitForSelector('h1:has-text("Списання № 1")');
  await p.getByRole('link', { name: /Кава зернова 1 кг/ }).click();
  await p.waitForSelector('text=Історія руху');
  await p.waitForSelector('text=Залишок: 7 шт');
  await shot(p, '11-product-card');

  // 6f. orders: new order for a company, confirm (reserve), ship a lot product, partial return
  await p.getByRole('link', { name: 'Замовлення' }).first().click();
  await p.waitForSelector('text=Замовлень ще немає');
  await p.getByRole('button', { name: 'Нове замовлення' }).click();
  await p.getByLabel(/^Компанія/).fill('Альфа');
  await p.getByRole('option', { name: /ТОВ Альфа Трейд/ }).click();
  await p.getByLabel(/Товар або послуга/).fill('Кава');
  await p.getByRole('option', { name: /Кава зернова 1 кг/ }).click();
  await p.getByLabel(/^Кількість/).fill('2');
  await p.waitForSelector('text=900,00');
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h1:has-text("Замовлення № 1")');
  await p.getByRole('button', { name: 'Підтвердити' }).click();
  await p.waitForSelector('text=Підтверджене');
  await p.waitForSelector('text=У резерві: 2');
  await p.getByRole('button', { name: 'Відвантажити' }).click();
  d = p.getByRole('dialog');
  await d.getByText('Автоматично', { exact: false }).first().waitFor({ state: 'attached' });
  await d.getByRole('button', { name: 'Відвантажити' }).click();
  await p.waitForSelector('text=Відвантаження № 1');
  await p.getByRole('button', { name: 'Повернення' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel(/^Повернути/).fill('1');
  await d.getByLabel('Причина').fill('Пошкоджена упаковка');
  await d.getByRole('button', { name: 'Повернення' }).click();
  await p.waitForSelector('text=Повернення № 1');
  await shot(p, '12-order');
  // 6g. invoice from the order (returned goods are not billed), payment, the order becomes paid
  await p.getByRole('button', { name: 'Виставити рахунок' }).click();
  await p.waitForSelector('h1:has-text("Рахунок № 1")');
  await p.waitForSelector('text=До сплати: 450,00');
  await p.getByRole('button', { name: 'Внести оплату' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Спосіб оплати').selectOption('cash');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.locator('main').getByText('Сплачено', { exact: true }).first().waitFor();
  await p.waitForSelector('text=Оплат ще немає', { state: 'detached' });
  await shot(p, '13-invoice');
  await p.getByRole('link', { name: 'Замовлення № 1' }).click();
  await p.getByText('Оплачено', { exact: true }).waitFor();
  await p.getByRole('link', { name: 'Кава зернова 1 кг' }).click();
  await p.waitForSelector('text=Залишок: 6 шт');

  // 6h. the home page shows the KPI of this sale: revenue, top seller, money received
  await p.getByRole('link', { name: 'Огляд' }).first().click();
  await p.waitForSelector('text=Найбільше продажів');
  await p.getByRole('button', { name: 'Показати таблицею' }).click();
  await p.waitForSelector('th:has-text("Виручка")');
  await p.getByRole('button', { name: 'Показати графік' }).click();
  if (await p.getByText('За цей період продажів немає.').count()) throw new Error('dashboard shows no sales');
  await p.getByText('Надійшло оплат').waitFor();
  await shot(p, '14-dashboard');

  // 6i. price list: wholesale price for a company shows up in a new order
  await p.getByRole('link', { name: 'Товари' }).first().click();
  await p.getByRole('button', { name: 'Прайс-листи' }).click();
  await p.waitForSelector('text=Прайс-листів ще немає');
  await p.getByRole('button', { name: 'Новий прайс-лист' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва', { exact: true }).fill('Опт');
  await d.getByLabel(/^Знижка на інші товари/).fill('10');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h1:has-text("Опт")');
  await p.getByLabel(/Додати товар/).fill('Кава');
  await p.getByRole('option', { name: /Кава зернова 1 кг/ }).click();
  await p.getByLabel('Ціна', { exact: true }).fill('400');
  await p.getByRole('button', { name: 'Зберегти ціни' }).click();
  await p.waitForSelector('text=−11,1%');
  await shot(p, '15-price-list');
  await p.getByRole('link', { name: 'Клієнти' }).first().click();
  await p.getByRole('link', { name: 'ТОВ Бета' }).click();
  await p.waitForSelector('h1:has-text("ТОВ Бета")');
  await p.getByRole('button', { name: 'Редагувати' }).first().click();
  d = p.getByRole('dialog');
  await d.getByLabel('Прайс-лист').selectOption({ label: 'Опт' });
  await d.getByLabel(/^Персональна знижка/).fill('5');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('dd:has-text("5%")');
  await p.getByRole('link', { name: 'Замовлення' }).first().click();
  await p.getByRole('button', { name: 'Нове замовлення' }).click();
  await p.getByLabel(/^Компанія/).fill('Бета');
  await p.getByRole('option', { name: /ТОВ Бета/ }).click();
  await p.getByLabel(/Товар або послуга/).fill('Кава');
  await p.getByRole('option', { name: /Кава зернова 1 кг/ }).click();
  await p.waitForSelector('text=Ціна з прайс-листа «Опт»');
  if (await p.getByLabel(/^Ціна,/).inputValue() !== '400') throw new Error('price list price not applied');
  if (await p.getByLabel(/^Знижка/).inputValue() !== '5') throw new Error('personal discount not applied');
  await p.waitForSelector('text=380,00');

  // 6j. contract on the company card, credit limit stops the order (owner may confirm anyway), act of reconciliation, debts tab
  await p.getByRole('link', { name: 'Клієнти' }).first().click();
  await p.getByRole('link', { name: 'ТОВ Бета' }).click();
  await p.waitForSelector('h1:has-text("ТОВ Бета")');
  await p.locator('h2:has-text("Договори")').locator('..').getByRole('button', { name: 'Додати' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Номер договору').fill('Д-1');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Договір № Д-1');
  await p.getByRole('button', { name: 'Редагувати' }).first().click();
  d = p.getByRole('dialog');
  await d.getByLabel(/^Кредитний ліміт/).fill('100');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('dt:has-text("Залишок ліміту")');
  await p.getByRole('link', { name: 'Замовлення' }).first().click();
  await p.getByRole('button', { name: 'Нове замовлення' }).click();
  await p.getByLabel(/^Компанія/).fill('Бета');
  await p.getByRole('option', { name: /ТОВ Бета/ }).click();
  await p.getByLabel(/Товар або послуга/).fill('Кава');
  await p.getByRole('option', { name: /Кава зернова 1 кг/ }).click();
  await p.waitForSelector('text=380,00');
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('dd:has-text("Договір № Д-1")');
  await p.getByRole('button', { name: 'Підтвердити' }).click();
  await p.waitForSelector('text=Перевищено кредитний ліміт');
  await p.getByRole('button', { name: 'Підтвердити все одно' }).click();
  await p.waitForSelector('text=Підтверджене');
  await p.goto(`${BASE}/clients`);
  await p.getByRole('link', { name: 'ТОВ Альфа Трейд' }).first().click();
  await p.getByRole('link', { name: 'Акт звірки' }).click();
  await p.waitForSelector('text=Акт звірки взаєморозрахунків');
  await p.waitForSelector('td:has-text("Рахунок № 1")');
  await shot(p, '16-statement');
  await p.getByRole('link', { name: 'Рахунки' }).first().click();
  await p.getByRole('tab', { name: 'Борги клієнтів' }).click();
  await p.waitForSelector('text=Нам винні');

  // 6k. connect an online shop: API key shown once, the OpenCart module downloads as a zip
  await p.getByRole('link', { name: 'Інтеграції' }).first().click();
  await p.waitForSelector('h1:has-text("Інтеграції")');
  await p.getByRole('button', { name: 'Підключити магазин' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва').fill('shop.example.com');
  await d.getByLabel(/^Адреса магазину/).fill('https://shop.example.com');
  await d.getByRole('button', { name: 'Підключити' }).click();
  await p.waitForSelector('text=Ключ для «shop.example.com»');
  const apiKey = await p.getByRole('dialog').getByLabel('API-ключ').inputValue();
  if (!/^andq_/.test(apiKey)) throw new Error(`unexpected API key: ${apiKey}`);
  await p.getByRole('button', { name: 'Я зберіг(ла) ключ' }).click();
  await p.waitForSelector(`text=${apiKey.slice(0, 12)}…`);
  const [download] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Завантажити модуль для OpenCart' }).click()]);
  if (download.suggestedFilename() !== 'andq.ocmod.zip') throw new Error(`unexpected module file: ${download.suggestedFilename()}`);
  if (SHOTS) await download.saveAs(`${SHOTS}/andq.ocmod.zip`);
  await shot(p, '17-integrations');

  // 6l. a webhook subscribed to new orders: signing secret shown once, test event queued
  await p.getByRole('tab', { name: 'Вебхуки' }).click();
  await p.getByRole('button', { name: 'Додати вебхук' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel(/^Адреса \(URL\)/).fill('https://erp.example.com/andq');
  await d.getByLabel('Нове замовлення').check();
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Секрет для підпису');
  if (!/^whsec_/.test(await p.getByRole('dialog').getByLabel('Секрет').inputValue())) throw new Error('no webhook secret');
  await p.getByRole('button', { name: 'Я зберіг(ла) ключ' }).click();
  await p.waitForSelector('text=https://erp.example.com/andq');
  await p.getByRole('button', { name: 'Перевірити' }).click();
  await p.waitForSelector('text=Тестову подію надіслано');
  await p.getByRole('button', { name: 'Журнал відправок' }).click();
  await p.waitForSelector('text=Тестова подія');
  await shot(p, '18-webhooks');
  await p.keyboard.press('Escape');

  // 6m. LiqPay (test mode) connected; a manual invoice gets a payment link
  await p.getByRole('tab', { name: 'Оплата' }).click();
  const liqpay = p.locator('div.p-5', { has: p.locator('h2:has-text("LiqPay")') });
  await liqpay.getByLabel('Публічний ключ (public_key)').fill('sandbox_i000000');
  await liqpay.getByLabel('Приватний ключ (private_key)').fill('sandbox_secret');
  await liqpay.getByLabel('Тестовий режим').check();
  await liqpay.getByRole('button', { name: 'Підключити' }).click();
  await liqpay.getByText('Підключено').waitFor();
  await p.goto(`${BASE}/invoices/new`);
  await p.getByLabel('1. Назва товару або послуги').fill('Консультація');
  await p.getByLabel(/^Ціна/).first().fill('500');
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h2:has-text("Онлайн-оплата")');
  await p.getByRole('button', { name: /Посилання LiqPay/ }).click();
  await p.waitForSelector('text=Очікує оплати');
  await shot(p, '19-payment-link');

  // 6n. Nova Poshta and Ukrposhta connected (fake carriers), delivery notes for order № 1, status refreshed
  if (npServer) {
    await p.goto(`${BASE}/integrations`);
    await p.getByRole('tab', { name: 'Доставка' }).click();
    const npCard = p.locator('div.p-5', { has: p.locator('h2:has-text("Нова пошта")') });
    await npCard.getByLabel('Ключ API').fill('np-key');
    await npCard.getByRole('button', { name: 'Підключити' }).click();
    await p.waitForSelector('text=ФОП Демо Відправник');
    await npCard.getByLabel('Місто').fill('Ки');
    await p.getByRole('option', { name: /Київ/ }).click();
    await npCard.getByLabel('Відділення або поштомат').fill('1');
    await p.getByRole('option', { name: /Відділення №1/ }).click();
    await npCard.getByRole('button', { name: 'Зберегти' }).click();
    await npCard.getByText('Підключено').waitFor();
    await p.goto(`${BASE}/orders`);
    await p.getByRole('link', { name: '1', exact: true }).click();
    await p.waitForSelector('h1:has-text("Замовлення № 1")');
    await p.getByRole('button', { name: 'Створити ТТН' }).click();
    d = p.getByRole('dialog');
    await d.getByLabel('Прізвище').fill('Шевченко');
    await d.getByLabel('Імʼя').fill('Тарас');
    await d.getByLabel('Телефон отримувача').fill('050 111 22 33');
    await d.getByLabel('Місто').fill('Льв');
    await p.getByRole('option', { name: /Львів/ }).click();
    await d.getByLabel('Відділення або поштомат').fill('2');
    await p.getByRole('option', { name: /Відділення №2/ }).click();
    await d.getByRole('button', { name: 'Створити ТТН' }).click();
    await p.waitForSelector('text=/Накладну 2045\\d+ створено/');
    await p.getByRole('button', { name: 'Оновити статус' }).click();
    await p.waitForSelector('text=Відправлення прямує до міста отримувача');
    // Ukrposhta: three tokens and the sender, then a shipment to a post office by postcode
    const orderUrl = p.url();
    await p.goto(`${BASE}/integrations`);
    await p.getByRole('tab', { name: 'Доставка' }).click();
    const upCard = p.locator('div.p-5', { has: p.locator('h2:has-text("Укрпошта")') });
    await upCard.getByLabel('Bearer eCom').fill('ecom-bearer');
    await upCard.getByLabel('Токен контрагента (counterparty token)').fill('cp-token');
    await upCard.getByLabel('Bearer StatusTracking').fill('track-bearer');
    await upCard.getByLabel('UUID відправника').fill(UP_SENDER);
    await upCard.getByRole('button', { name: 'Підключити' }).click();
    await upCard.getByText('Підключено').waitFor();
    await p.goto(orderUrl);
    await p.getByRole('button', { name: 'ТТН Укрпошта' }).click();
    d = p.getByRole('dialog');
    await d.getByLabel('Прізвище').fill('Українка');
    await d.getByLabel('Імʼя').fill('Леся');
    await d.getByLabel('Телефон отримувача').fill('067 111 22 33');
    await d.getByLabel('Індекс відділення').fill('79000');
    await d.getByLabel(/^Місто/).fill('Львів');
    await d.getByLabel('Найбільша сторона, см').fill('30');
    await d.getByRole('button', { name: 'Створити ТТН' }).click();
    await p.waitForSelector('text=/Накладну 05\\d+ створено/');
    await p.waitForSelector('text=відділення 79000, Львів');
    await shot(p, '20-delivery-note');
  }

  // 6o. Binotel connected (fake PBX): my extension, an incoming call pops up with the client's card, goes to the history
  if (pbxServer) {
    await p.goto(`${BASE}/integrations`);
    await p.getByRole('tab', { name: 'Телефонія' }).click();
    const card = p.getByTestId('pbx-binotel');
    await card.getByLabel('Ключ (key)').fill('bkey');
    await card.getByLabel('Секрет (secret)').fill('bsecret');
    await card.getByRole('button', { name: 'Підключити' }).click();
    await card.getByText('Підключено').waitFor();
    const hook = await card.getByLabel('Адреса для повідомлень про дзвінки').inputValue();
    await p.getByLabel('Внутрішній номер: Олексій Петренко').fill('901');
    await p.locator('div.rounded-xl', { has: p.getByRole('heading', { name: 'Внутрішні номери співробітників' }) }).getByRole('button', { name: 'Зберегти' }).click();
    await p.waitForSelector('text=Зміни збережено');
    const notify = (form) => fetch(hook, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form }).then((r) => { if (!r.ok) throw new Error(`webhook ${r.status}`); });
    await notify('requestType=receivedTheCall&generalCallID=55501&callType=0&externalNumber=0442223344&internalNumber=901');
    const popup = p.getByRole('status').filter({ hasText: 'Вхідний дзвінок' });
    await popup.getByText('ТОВ Альфа Трейд').waitFor({ timeout: 15000 });
    await shot(p, '21-incoming-call');
    await notify(`requestType=apiCallCompleted&callDetails[generalCallID]=55501&callDetails[callType]=0&callDetails[externalNumber]=0442223344&callDetails[internalNumber]=901&callDetails[startTime]=${Math.floor(Date.now() / 1000) - 120}&callDetails[waitsec]=6&callDetails[billsec]=95&callDetails[disposition]=ANSWER`);
    await notify('requestType=apiCallCompleted&callDetails[generalCallID]=55502&callDetails[callType]=0&callDetails[externalNumber]=0939998877&callDetails[internalNumber]=901&callDetails[waitsec]=20&callDetails[billsec]=0&callDetails[disposition]=NOANSWER');
    await popup.waitFor({ state: 'detached', timeout: 15000 });
    await p.getByRole('link', { name: 'Дзвінки' }).first().click();
    await p.waitForSelector('h1:has-text("Дзвінки")');
    await p.waitForSelector('td:has-text("1:35")');
    await p.locator('td').getByText('Пропущений', { exact: true }).waitFor();
    await shot(p, '22-calls');
    await p.getByRole('link', { name: 'ТОВ Альфа Трейд' }).click();
    await p.waitForSelector('text=Вхідний дзвінок · 1:35');
    await p.getByRole('button', { name: 'Подзвонити' }).click();
    await p.waitForSelector('text=Зʼєднуємо');
  }

  // 6p. automation rule: a new contact becomes a "greet" task for whoever added it
  await p.goto(`${BASE}/tasks`);
  await p.getByRole('button', { name: 'Автоматизація' }).click();
  await p.waitForSelector('h1:has-text("Автоматизація")');
  await p.getByRole('button', { name: 'Нове правило' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Назва правила').fill('Новий контакт');
  await d.getByLabel('Подія').selectOption({ label: 'Додано контакт' });
  await d.getByLabel('Назва задачі').fill('Привітати {{client}}');
  await d.getByLabel('Виконавець').selectOption({ label: 'Хто зробив зміну' });
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.getByTestId('automation-rule').getByText('Ще не спрацьовувало').waitFor();
  await p.goto(`${BASE}/clients?tab=contacts`);
  await p.getByRole('button', { name: 'Новий контакт' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel(/Прізвище/).fill('Мельник');
  await d.getByLabel(/Імʼя/).fill('Андрій');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('h1:has-text("Мельник Андрій")');
  await p.goto(`${BASE}/tasks`);
  await p.waitForSelector('text=Привітати Мельник Андрій');
  await p.goto(`${BASE}/tasks/automation`);
  await p.getByTestId('automation-rule').getByText(/Спрацювань: 1/).waitFor();
  await shot(p, '23-automation');

  // 6q. accounting: chart of accounts for the legal entity, a manual entry, trial balance, reversal, closed month
  await p.getByRole('link', { name: 'Бухоблік' }).first().click();
  await p.getByRole('button', { name: 'Увімкнути облік' }).click();
  await p.getByRole('button', { name: 'Нова операція' }).click();
  d = p.getByRole('dialog');
  await d.getByLabel('Зміст операції').fill('Внесок до статутного капіталу');
  await d.getByLabel('Рахунок 1').selectOption({ label: '311 Поточні рахунки в національній валюті' });
  await d.getByLabel('Дт 1').fill('50000');
  await d.getByLabel('Рахунок 2').selectOption({ label: '40 Зареєстрований (пайовий) капітал' });
  await d.getByLabel('Кт 2').fill('40000');
  await d.getByRole('button', { name: 'Провести' }).click();
  await d.getByText('Сума по дебету має дорівнювати сумі по кредиту.').first().waitFor();
  await d.getByLabel('Кт 2').fill('50000');
  await d.getByRole('button', { name: 'Провести' }).click();
  await p.waitForSelector('text=Операцію № 1 проведено');
  await p.getByRole('tab', { name: 'Оборотно-сальдова відомість' }).click();
  await p.getByRole('button', { name: /^311 / }).click();
  d = p.getByRole('dialog');
  await d.getByText('Внесок до статутного капіталу').waitFor();
  await shot(p, '25-account-card');
  await d.getByRole('button', { name: 'Закрити' }).last().click();
  await shot(p, '24-trial-balance');
  await p.getByRole('tab', { name: 'Журнал проводок' }).click();
  await p.getByRole('button', { name: 'Сторнувати' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Сторнувати' }).click();
  await p.waitForSelector('text=Створено сторно № 2');
  await p.getByRole('tab', { name: 'Періоди' }).click();
  await p.getByRole('button', { name: 'Закрити місяць' }).first().click();
  await p.getByText('Закритий', { exact: true }).first().waitFor();
  await p.getByRole('button', { name: 'Відкрити знову' }).first().click();
  await p.getByText('Відкритий', { exact: true }).first().waitFor();
  // automatic postings: the orders shipped earlier this month become entries
  await p.getByRole('tab', { name: 'Автопроводки' }).click();
  await p.getByLabel('Проводити документи автоматично').check();
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Налаштування збережено');
  await p.getByText(/Не проведено документів: \d+/).waitFor();
  await p.getByRole('button', { name: 'Провести зараз' }).click();
  await p.waitForSelector('text=/Проведено документів: [1-9]/');
  await shot(p, '26-auto-postings');
  await p.getByRole('tab', { name: 'Журнал проводок' }).click();
  await p.getByText(/Реалізація за замовленням/).first().waitFor();
  // ПДВ: the legal entity becomes a VAT payer; tax invoices for this month's shipments, registration recorded
  await p.getByRole('link', { name: 'Структура компанії' }).first().click();
  await p.getByRole('button', { name: 'Редагувати' }).first().click();
  d = p.getByRole('dialog');
  await d.getByLabel('Платник ПДВ').check();
  await d.getByLabel(/ІПН платника ПДВ/).fill('143605726543');
  await d.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=ІПН платника ПДВ: 143605726543');
  await p.getByRole('link', { name: 'Бухоблік' }).first().click();
  await p.getByRole('tab', { name: 'ПДВ' }).click();
  await p.getByLabel('Складати податкові накладні автоматично').check();
  await p.waitForSelector('text=Налаштування ПДВ збережено');
  await p.getByRole('button', { name: 'Скласти пропущені' }).click();
  await p.waitForSelector('text=/Складено документів: [1-9]/');
  await shot(p, '27-vat-register');
  await p.locator('tbody tr').first().click();
  d = p.getByRole('dialog');
  await d.getByRole('button', { name: 'Внести реєстрацію' }).click();
  await d.getByLabel('Реєстраційний номер у ЄРПН').fill('9123456789');
  await d.getByRole('button', { name: 'Внести реєстрацію' }).click();
  await p.waitForSelector('text=Реєстрацію внесено');
  await d.getByText('№ 9123456789', { exact: false }).waitFor();
  await d.getByRole('button', { name: 'Закрити' }).last().click();

  // 6r. analytics: sales of this month by period and by product
  await p.getByRole('link', { name: 'Аналітика' }).first().click();
  await p.getByText('Валовий прибуток').first().waitFor();
  await p.getByRole('img', { name: 'Виручка за період' }).waitFor();
  await p.getByLabel('Групувати').selectOption({ label: 'За товарами' });
  await p.locator('th', { hasText: 'За товарами' }).waitFor();
  await shot(p, '28-analytics-sales');
  await p.getByRole('tab', { name: 'Команда' }).click();
  await p.locator('th', { hasText: 'Співробітник' }).waitFor();
  await p.locator('tbody tr').first().waitFor();
  await shot(p, '29-analytics-team');
  await p.getByRole('tab', { name: 'Клієнти' }).click();
  await p.getByText('Купували за період').waitFor();
  await p.getByText('Клієнти за виручкою').waitFor();
  await shot(p, '30-analytics-clients');
  await p.getByRole('tab', { name: 'Склад' }).click();
  await p.getByText('Товарів у наявності').waitFor();
  await p.locator('th', { hasText: 'Днів запасу' }).waitFor();
  await shot(p, '31-analytics-stock');

  // 6s. plan & billing: without a plan the organization has everything
  await p.getByRole('link', { name: 'Тариф і оплата' }).first().click();
  await p.getByText('Без обмежень', { exact: true }).waitFor();
  await shot(p, '32-billing-unlimited');

  // 6t. platform owner's panel (needs SMOKE_DATABASE_URL to make the owner a platform admin)
  if (SMOKE_DB) {
    const { Client } = createRequire(new URL('../../api/package.json', import.meta.url))('pg');
    const c = new Client({ connectionString: SMOKE_DB });
    await c.connect();
    await c.query('UPDATE platform.users SET is_platform_admin = true WHERE email = $1', [ownerEmail]);
    await c.end();
    await p.reload();
    await p.getByRole('link', { name: 'Платформа' }).first().click();
    await p.getByRole('tab', { name: 'Тарифи' }).click();
    await p.getByRole('button', { name: 'Новий тариф' }).click();
    const pd = p.getByRole('dialog');
    await pd.getByLabel('Назва').fill('Старт');
    await pd.getByLabel('Код').fill(`start-${stamp}`);
    await pd.getByLabel('Ціна за місяць').fill('499');
    await pd.getByLabel('Ціна за рік').fill('4990');
    await pd.getByLabel('Ліміт співробітників').fill('10');
    await pd.getByLabel('Бухоблік і ПДВ').uncheck();
    await pd.getByLabel('Аналітика та KPI').uncheck();
    await pd.getByRole('button', { name: 'Зберегти' }).click();
    await p.locator('[data-testid="plan-row"]', { hasText: 'Старт' }).first().waitFor();
    await shot(p, '33-platform-plans');
    await p.getByRole('tab', { name: 'Організації' }).click();
    await p.getByLabel('Назва, адреса або e-mail власника').fill(ownerEmail);
    const row = p.locator('[data-testid="org-row"]', { hasText: ownerEmail });
    await row.getByRole('button', { name: 'Змінити тариф' }).click();
    const sd = p.getByRole('dialog');
    await sd.locator('select[name="planId"]').selectOption({ label: 'Старт' });
    await sd.getByLabel(/Оплачено до/).fill('2030-12-31');
    await sd.getByRole('button', { name: 'Зберегти' }).click();
    await row.getByText('Старт').waitFor();
    await shot(p, '34-platform-orgs');
    await p.reload();
    await p.getByRole('link', { name: 'Тариф і оплата' }).first().click();
    await p.getByText('Оплачено до').first().waitFor();
    if (await p.getByRole('link', { name: 'Бухоблік' }).count()) throw new Error('accounting is still in the menu outside the plan');
    if (await p.getByRole('link', { name: 'Аналітика' }).count()) throw new Error('analytics is still in the menu outside the plan');
    await shot(p, '35-billing-plan');

    // 6u. manual subscription invoice: requisites → invoice → marked paid by the platform owner
    await p.getByRole('link', { name: 'Платформа' }).first().click();
    await p.getByRole('tab', { name: 'Налаштування' }).click();
    await p.getByLabel(/Отримувач \(ФОП/).fill('ФОП Петренко О. І.');
    await p.getByLabel(/^ЄДРПОУ \/ РНОКПП/).fill('3012345678');
    await p.getByLabel(/^IBAN/).fill('UA213223130000026007233566001');
    await p.getByLabel(/^Додатково/).fill('Без ПДВ');
    await p.getByRole('button', { name: 'Зберегти' }).click();
    await p.waitForSelector('text=Зміни збережено');
    await p.getByRole('link', { name: 'Тариф і оплата' }).first().click();
    await p.getByRole('button', { name: 'Рахунок на продовження' }).click();
    await p.getByTestId('billing-invoice').getByText('ФОП Петренко О. І.').waitFor();
    await p.getByText(/Підписка andQ, тариф «Старт»/).waitFor();
    await shot(p, '36-subscription-invoice');
    await p.getByRole('link', { name: 'Платформа' }).first().click();
    await p.getByRole('tab', { name: 'Рахунки' }).click();
    const invRow = p.locator('[data-testid="platform-invoice-row"]', { hasText: 'Старт' }).first();
    await invRow.getByRole('button', { name: 'Оплачено' }).click();
    await shot(p, '37-platform-pay');
    await p.getByRole('dialog').getByRole('button', { name: 'Оплачено' }).click();
    await p.waitForSelector('text=Зміни збережено');
    await p.getByRole('link', { name: 'Тариф і оплата' }).first().click();
    await p.locator('[data-testid="billing-invoice-row"]', { hasText: 'Оплачено' }).first().waitFor();
  }

  // 7. settings, language, audit log
  await p.getByRole('link', { name: 'Організація' }).first().click();
  await p.getByLabel('Базова валюта').selectOption('EUR');
  await p.getByRole('button', { name: 'Зберегти' }).click();
  await p.waitForSelector('text=Зміни збережено');
  await p.getByRole('link', { name: 'Журнал дій' }).first().click();
  await p.waitForSelector('text=Відкрив(ла) місяць');
  await shot(p, '04-audit');
  await p.getByLabel('Мова').first().selectOption('en');
  await p.waitForSelector('h1:has-text("Activity log")');
  await p.reload(); // session restored from the HttpOnly refresh cookie
  await p.waitForSelector('h1:has-text("Activity log")');

  // 8. sign out
  await p.getByRole('button', { name: 'Олексій Петренко' }).click();
  await p.getByRole('menuitem', { name: 'Sign out' }).click();
  await p.waitForURL(/\/login/);
  await p.goto(`${BASE}/team`);
  await p.waitForURL(/\/login\?redirect=%2Fteam/);

  if (errors.length) throw new Error(`Page errors: ${errors.join('; ')}`);
  console.log('UI smoke test passed');
} catch (err) {
  console.error('UI smoke test FAILED:', err.message);
  if (errors.length) console.error('Page errors:', errors.join('; '));
  if (SHOTS) for (const [i, pg] of browser.contexts().flatMap((c) => c.pages()).entries()) await pg.screenshot({ path: `${SHOTS}/failure-${i}.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  npServer?.close();
  upServer?.close();
  pbxServer?.close();
}
