import { INestApplication } from '@nestjs/common';
import type { Client } from 'pg';
import { addMember, api, bearer, bootApp, dbAs, register, Session } from './helpers';

const V = '/api/v1';
interface Account { id: string; code: string; name: string; isPostable: boolean; parentId: string | null; hasEntries: boolean }

describe('Accounting core (chart, journal, periods, reports)', () => {
  let app: INestApplication;
  let db: Client;
  let owner: Session;
  let employee: Session;
  let other: Session;
  let le: string;
  let acc: Record<string, Account>;
  let companyId: string;
  const post = (path: string, body: object, who: Session = owner) => api(app).post(`${V}${path}`).set(bearer(who)).send(body);
  const put = (path: string, body: object, who: Session = owner) => api(app).put(`${V}${path}`).set(bearer(who)).send(body);
  const get = (path: string, who: Session = owner) => api(app).get(`${V}${path}`).set(bearer(who));
  const line = (code: string, debit: number, credit = 0, extra: object = {}) => ({ accountId: acc[code]!.id, debit, credit, ...extra });
  const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }).slice(0, 7);

  beforeAll(async () => {
    app = await bootApp();
    db = await dbAs('owner');
    owner = await register(app, { org: 'Books Co', name: 'Owner' });
    other = await register(app, { org: 'Other Co', name: 'Other' });
    const roles = (await get('/roles')).body as { id: string; systemKey: string | null }[];
    employee = await addMember(app, owner, [roles.find((r) => r.systemKey === 'employee')!.id]);
    le = (await post('/legal-entities', { name: 'ТОВ «Бухгалтерія»', taxId: '14360570' }).expect(201)).body.id;
    companyId = (await post('/companies', { name: 'ТОВ Покупець' }).expect(201)).body.id;
  });
  afterAll(async () => {
    await db.end();
    await app.close();
  });

  it('turns accounting on with the Ukrainian chart of accounts; employees have no access by default', async () => {
    await get('/accounting/entities', employee).expect(403);
    const list = (await get('/accounting/entities').expect(200)).body as { id: string; enabled: boolean }[];
    expect(list.find((x) => x.id === le)).toMatchObject({ enabled: false });
    expect((await get(`/accounting/entities/${le}/accounts`).expect(400)).body.error.code).toBe('accounting_not_enabled');
    const chart = (await post(`/accounting/entities/${le}/enable`, {}).expect(201)).body as Account[];
    acc = Object.fromEntries(chart.map((a) => [a.code, a]));
    expect(acc['311']).toMatchObject({ name: 'Поточні рахунки в національній валюті', isPostable: true });
    expect(acc['31']).toMatchObject({ isPostable: false });
    expect(acc['361']!.parentId).toBe(acc['36']!.id);
    expect(Object.keys(acc)).toEqual(expect.arrayContaining(['10', '281', '301', '361', '631', '641', '643', '644', '701', '702', '791', '901', '902', '92', '93']));
    expect((await post(`/accounting/entities/${le}/enable`, {}).expect(409)).body.error.code).toBe('accounting_enabled');
  });

  it('adds sub-accounts; a group account takes no entries', async () => {
    expect((await post(`/accounting/entities/${le}/accounts`, { parentId: acc['311']!.id, code: '312.1', name: 'X' }).expect(400)).body.error.code).toBe('account_code_invalid');
    const sub = (await post(`/accounting/entities/${le}/accounts`, { parentId: acc['311']!.id, code: '311.1', name: 'ПриватБанк' }).expect(201)).body as Account;
    expect((await post(`/accounting/entities/${le}/accounts`, { parentId: acc['311']!.id, code: '311.1', name: 'Дубль' }).expect(409)).body.error.code).toBe('account_code_taken');
    const chart = (await get(`/accounting/entities/${le}/accounts`).expect(200)).body as Account[];
    acc = Object.fromEntries(chart.map((a) => [a.code, a]));
    expect(acc['311']!.isPostable).toBe(false);
    expect(sub.code).toBe('311.1');
    const r = await post('/accounting/journal', { legalEntityId: le, date: `${month}-01`, description: 'Тест', lines: [line('311', 100), line('40', 0, 100)] }).expect(400);
    expect(r.body.error.code).toBe('account_not_postable');
  });

  it('posts balanced entries only; reports a trial balance and an account card', async () => {
    const bad = await post('/accounting/journal', { legalEntityId: le, date: `${month}-01`, description: 'X', lines: [line('311.1', 100), line('40', 0, 90)] }).expect(400);
    expect(JSON.stringify(bad.body)).toContain('entry_unbalanced');
    const capital = (await post('/accounting/journal', { legalEntityId: le, date: `${month}-01`, description: 'Внесок до статутного капіталу', lines: [line('311.1', 50000), line('40', 0, 50000)] }).expect(201)).body;
    expect(capital).toMatchObject({ number: 1, total: 50000, status: 'posted', sourceType: 'manual' });
    await post('/accounting/journal', {
      legalEntityId: le, date: `${month}-02`, description: 'Реалізація товарів',
      lines: [line('361', 12000, 0, { companyId }), line('702', 0, 10000), line('643', 0, 2000)],
    }).expect(201);
    await post('/accounting/journal', { legalEntityId: le, date: `${month}-03`, description: 'Оплата від покупця', lines: [line('311.1', 12000), line('361', 0, 12000, { companyId })] }).expect(201);

    const tb = (await get(`/accounting/trial-balance?legalEntityId=${le}&from=${month}-01&to=${month}-28`).expect(200)).body;
    const row = (code: string) => tb.rows.find((r: { code: string }) => r.code === code);
    expect(row('311.1')).toMatchObject({ turnover: { debit: 62000, credit: 0 }, closing: { debit: 62000, credit: 0 } });
    expect(row('31')).toMatchObject({ closing: { debit: 62000, credit: 0 }, isGroup: true });
    expect(row('361')).toMatchObject({ turnover: { debit: 12000, credit: 12000 }, closing: { debit: 0, credit: 0 } });
    expect(row('643')).toMatchObject({ closing: { debit: 0, credit: 2000 } });
    expect(tb.totals.turnover).toEqual({ debit: 74000, credit: 74000 });
    expect(tb.totals.closing.debit).toBe(tb.totals.closing.credit);

    const later = (await get(`/accounting/trial-balance?legalEntityId=${le}&from=${month}-03&to=${month}-28`)).body;
    expect(later.rows.find((r: { code: string }) => r.code === '311.1')).toMatchObject({ opening: { debit: 50000 }, turnover: { debit: 12000 } });

    const card = (await get(`/accounting/account-card?legalEntityId=${le}&accountId=${acc['31']!.id}&from=${month}-01&to=${month}-28`).expect(200)).body;
    expect(card.items.map((i: { contra: string[]; balance: number }) => [i.contra, i.balance])).toEqual([[['40'], 50000], [['361'], 62000]]);
    expect(card).toMatchObject({ opening: 0, closing: 62000, turnover: { debit: 62000, credit: 0 } });
    expect((await get(`/accounting/journal?legalEntityId=${le}&accountId=${acc['361']!.id}`)).body.total).toBe(2);
  });

  it('posted entries are immutable: only a reversal; the database refuses direct changes', async () => {
    const j = (await get(`/accounting/journal?legalEntityId=${le}`)).body.items as { id: string; number: number; description: string }[];
    const sale = j.find((e) => e.description === 'Реалізація товарів')!;
    const rev = (await post(`/accounting/journal/${sale.id}/reverse`, {}).expect(201)).body;
    expect(rev).toMatchObject({ reversalOfId: sale.id, description: `Сторно № ${sale.number}: Реалізація товарів`, total: 12000 });
    expect(rev.lines.find((l: { account: { code: string } }) => l.account.code === '702')).toMatchObject({ debit: 10000, credit: 0 });
    expect((await get(`/accounting/journal/${sale.id}`)).body).toMatchObject({ status: 'reversed', reversedBy: { id: rev.id } });
    expect((await post(`/accounting/journal/${sale.id}/reverse`, {}).expect(409)).body.error.code).toBe('entry_reversed');
    expect((await post(`/accounting/journal/${rev.id}/reverse`, {}).expect(409)).body.error.code).toBe('entry_is_reversal');
    // the API role cannot alter or delete journal rows
    const appDb = await dbAs('app');
    await expect(appDb.query('delete from app.journal_lines')).rejects.toThrow();
    await appDb.end();
    await expect(db.query('update app.journal_entries set description = $1 where id = $2', ['changed', sale.id])).rejects.toThrow(/immutable/);
    await expect(db.query(`insert into app.journal_lines (tenant_id, entry_id, legal_entity_id, account_id, debit) select tenant_id, id, legal_entity_id, $2, 5 from app.journal_entries where id = $1`, [sale.id, acc['311.1']!.id])).rejects.toThrow(/unbalanced/);
  });

  it('closes and reopens months; nothing is posted into a closed month', async () => {
    const periods = (await put('/accounting/periods', { legalEntityId: le, month, status: 'closed' }).expect(200)).body as { month: string; status: string; closedBy: string }[];
    expect(periods[0]).toMatchObject({ month, status: 'closed', closedBy: 'Owner' });
    await put('/accounting/periods', { legalEntityId: le, month, status: 'closed' }, employee).expect(403);
    const r = await post('/accounting/journal', { legalEntityId: le, date: `${month}-05`, description: 'X', lines: [line('311.1', 1), line('40', 0, 1)] }).expect(409);
    expect(r.body.error.code).toBe('period_closed');
    const j = (await get(`/accounting/journal?legalEntityId=${le}`)).body.items as { id: string; status: string; reversalOfId: string | null }[];
    expect((await post(`/accounting/journal/${j.find((e) => e.status === 'posted' && !e.reversalOfId)!.id}/reverse`, {}).expect(409)).body.error.code).toBe('period_closed');
    await put('/accounting/periods', { legalEntityId: le, month, status: 'open' }).expect(200);
    await post('/accounting/journal', { legalEntityId: le, date: `${month}-05`, description: 'Після відкриття', lines: [line('311.1', 1), line('40', 0, 1)] }).expect(201);
  });

  it('books are private to the organization', async () => {
    expect((await get('/accounting/entities', other).expect(200)).body.find((x: { id: string }) => x.id === le)).toBeUndefined();
    await get(`/accounting/entities/${le}/accounts`, other).expect(404);
    expect((await get(`/accounting/journal?legalEntityId=${le}`, other).expect(404)).body.error.code).toBe('legal_entity_not_found');
  });
});
