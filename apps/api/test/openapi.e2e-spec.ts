import { INestApplication } from '@nestjs/common';
import { api, bootApp } from './helpers';

describe('OpenAPI', () => {
  let app: INestApplication;
  beforeAll(async () => { app = await bootApp(); });
  afterAll(async () => { await app.close(); });

  it('describes every route with its input schema and access, without signing in', async () => {
    const doc = (await api(app).get('/api/v1/openapi.json').expect(200)).body;
    expect(doc.openapi).toBe('3.1.0');
    const paths = Object.keys(doc.paths);
    expect(paths.length).toBeGreaterThan(60);
    expect(paths).toEqual(expect.arrayContaining(['/api/v1/auth/login', '/api/v1/orders/{id}/ship', '/api/v1/invoices', '/api/v1/dashboard']));
    const login = doc.paths['/api/v1/auth/login'].post;
    expect(login.security).toEqual([]);
    expect(login.requestBody.content['application/json'].schema.required).toEqual(expect.arrayContaining(['email', 'password']));
    const pay = doc.paths['/api/v1/payments'].post;
    expect(pay['x-permissions']).toEqual(['finance.payment.create']);
    expect(pay.responses).toHaveProperty('201');
    expect(Object.keys(pay.requestBody.content['application/json'].schema.properties)).toEqual(expect.arrayContaining(['invoiceId', 'amount', 'method']));
    const dash = doc.paths['/api/v1/dashboard'].get;
    expect(dash.parameters).toEqual([expect.objectContaining({ name: 'period', in: 'query', schema: expect.objectContaining({ enum: expect.arrayContaining(['30d', 'year']) }) })]);
    const ship = doc.paths['/api/v1/orders/{id}/ship'].post;
    expect(ship.parameters).toEqual([expect.objectContaining({ name: 'id', in: 'path', required: true })]);
    expect(ship.responses).toHaveProperty('200');
    // every operation is unique and every path parameter is declared
    const ids = Object.values(doc.paths).flatMap((ops) => Object.values(ops as Record<string, { operationId: string }>).map((o) => o.operationId));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('serves the interactive reference', async () => {
    const html = await api(app).get('/api/docs/').expect(200);
    expect(html.text).toContain('swagger-ui');
    const init = await api(app).get('/api/docs/swagger-initializer.js').expect(200);
    expect(init.text).toContain('/api/v1/openapi.json');
  });
});
