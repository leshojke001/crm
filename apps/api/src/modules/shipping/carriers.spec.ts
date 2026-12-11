import { normalizeUaPhone } from '@crm/shared';
import { isoDate, npDate, npStatus } from './novaposhta';
import { upStatus } from './ukrposhta';

describe('Nova Poshta helpers', () => {
  it('normalizes Ukrainian mobile numbers', () => {
    expect(normalizeUaPhone('+38 (050) 111-22-33')).toBe('380501112233');
    expect(normalizeUaPhone('0501112233')).toBe('380501112233');
    expect(normalizeUaPhone('501112233')).toBe('380501112233');
    expect(normalizeUaPhone('12345')).toBeNull();
    expect(normalizeUaPhone('+48 501 112 233')).toBeNull();
  });

  it('maps status codes', () => {
    expect(npStatus('1')).toBe('created');
    expect(npStatus(5)).toBe('in_transit');
    expect(npStatus('7')).toBe('arrived');
    expect(npStatus('9')).toBe('delivered');
    expect(npStatus('103')).toBe('returning');
    expect(npStatus('2')).toBe('canceled');
    expect(npStatus('3')).toBeNull();
    expect(npStatus('999')).toBe('in_transit');
  });

  it('formats and reads dates', () => {
    expect(npDate(new Date('2026-12-31T23:30:00Z'))).toBe('01.01.2027'); // Kyiv is ahead of UTC
    expect(isoDate('20.12.2026')).toBe('2026-12-20');
    expect(isoDate('2026-12-21 18:00:00')).toBe('2026-12-21');
    expect(isoDate('')).toBeNull();
  });

  it('maps Ukrposhta events', () => {
    expect(upStatus(10100)).toBe('created');
    expect(upStatus(20800)).toBe('in_transit');
    expect(upStatus(21700)).toBe('arrived');
    expect(upStatus(41000)).toBe('delivered');
    expect(upStatus(41000, 10)).toBe('returned');
    expect(upStatus(31200)).toBe('returning');
    expect(upStatus(10603)).toBe('canceled');
    expect(upStatus(undefined)).toBeNull();
  });
});
