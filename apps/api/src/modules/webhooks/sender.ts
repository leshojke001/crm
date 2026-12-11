import { createHmac } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

/** Addresses a webhook may never reach in production: loopback, private networks, link-local (cloud metadata)… */
const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) blocked.addSubnet(net, bits, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);   // IPv4-mapped IPv6
  if (mapped) return blocked.check(mapped[1]!, 'ipv4');
  return blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

export interface SendResult { ok: boolean; status: number | null; body: string | null; error: string | null }

/** Signature that receivers check: HMAC-SHA256 of "<timestamp>.<body>" with the endpoint's secret. */
export function signature(secret: string, timestamp: number, body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/**
 * Posts a webhook. The address is resolved once and checked before connecting (no DNS-rebinding window);
 * redirects are not followed; only 2xx counts as delivered.
 */
export function send(url: string, body: string, headers: Record<string, string>, opts: { allowPrivate: boolean; timeoutMs?: number }): Promise<SendResult> {
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL(url); } catch { return resolve({ ok: false, status: null, body: null, error: 'url_invalid' }); }
    if (u.protocol !== 'https:' && !(opts.allowPrivate && u.protocol === 'http:')) return resolve({ ok: false, status: null, body: null, error: 'https_required' });
    const lookup = (host: string, options: object, cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
      dnsLookup(host, { ...options, all: true }, (err, addresses) => {
        if (err) return cb(err, '', 4);
        const list = addresses as LookupAddress[];
        if (!opts.allowPrivate && list.some((a) => isPrivateAddress(a.address))) {
          return cb(Object.assign(new Error('private_address'), { code: 'EPRIVATE' }), '', 4);
        }
        const all = (options as { all?: boolean }).all;
        return all ? cb(null, list) : cb(null, list[0]!.address, list[0]!.family);
      });
    };
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'POST', lookup: lookup as never, timeout: opts.timeoutMs ?? 10_000,
      headers: { 'content-type': 'application/json', 'user-agent': 'andQ-Webhooks/1.0', 'content-length': Buffer.byteLength(body), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { if (text.length < 1000) text += c; });
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        resolve({ ok: status >= 200 && status < 300, status, body: text.slice(0, 1000) || null, error: status >= 200 && status < 300 ? null : `http_${status}` });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e: NodeJS.ErrnoException) => resolve({ ok: false, status: null, body: null, error: (e.code === 'EPRIVATE' ? 'private_address' : e.message).slice(0, 500) }));
    req.end(body);
  });
}
