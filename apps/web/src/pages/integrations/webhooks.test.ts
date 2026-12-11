import { WEBHOOK_EVENTS, WEBHOOK_GROUPS } from '@crm/shared';
import { en } from '@/i18n/en';
import { uk } from '@/i18n/uk';

describe('webhook event labels', () => {
  it('every event and group is translated in both languages', () => {
    for (const dict of [uk, en]) {
      const w = dict.webhooks as Record<string, string>;
      for (const e of WEBHOOK_EVENTS) expect(w[`event_${e.replace('.', '_')}`], e).toBeTruthy();
      for (const g of WEBHOOK_GROUPS) expect(w[`group_${g}`], g).toBeTruthy();
    }
  });
});
