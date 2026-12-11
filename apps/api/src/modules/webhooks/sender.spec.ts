import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isPrivateAddress, send, signature } from './sender';

describe('webhook sender', () => {
  it('knows private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '0.0.0.0', '::ffff:127.0.0.1']) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2a00:1450::1']) expect(isPrivateAddress(ip)).toBe(false);
  });

  it('posts with headers, refuses private addresses unless allowed', async () => {
    const got: { headers: http.IncomingHttpHeaders; body: string }[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => { got.push({ headers: req.headers, body }); res.writeHead(req.url === '/fail' ? 500 : 200).end('ok'); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const ok = await send(`http://localhost:${port}/hook`, '{"a":1}', { 'x-test': '1' }, { allowPrivate: true });
      expect(ok).toEqual({ ok: true, status: 200, body: 'ok', error: null });
      expect(got[0]).toMatchObject({ body: '{"a":1}', headers: { 'x-test': '1', 'content-type': 'application/json' } });
      expect(await send(`http://localhost:${port}/fail`, '{}', {}, { allowPrivate: true })).toMatchObject({ ok: false, status: 500, error: 'http_500' });
      expect(await send(`http://localhost:${port}/hook`, '{}', {}, { allowPrivate: false })).toMatchObject({ ok: false, error: 'https_required' });
      expect(await send(`https://localhost:${port}/hook`, '{}', {}, { allowPrivate: false })).toMatchObject({ ok: false, error: 'private_address' });
      expect(got).toHaveLength(2);
    } finally { server.close(); }
  });

  it('signs timestamp and body', () => {
    expect(signature('s', 1700000000, '{}')).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signature('s', 1700000000, '{}')).not.toBe(signature('s', 1700000001, '{}'));
  });
});
