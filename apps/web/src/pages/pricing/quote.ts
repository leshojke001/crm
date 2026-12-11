import { useEffect, useRef } from 'react';
import type { TFunction } from 'i18next';
import { api } from '@/lib/api';
import type { LinePrice } from '@/lib/types';

export interface QuoteLine { key: string; variantId: string; qty: number }

/** Where the suggested price came from, shown under the price field. */
export function priceSource(t: TFunction, p: LinePrice | undefined): string | undefined {
  if (!p?.priceList || p.source === 'base') return undefined;
  if (p.source === 'adjusted') return t('pricing.fromListPct', { name: p.priceList.name });
  return p.minQty && p.minQty > 1 ? t('pricing.fromListTier', { name: p.priceList.name, qty: p.minQty }) : t('pricing.fromList', { name: p.priceList.name });
}

/**
 * Asks the API for the customer's prices of the given lines (price list, quantity tiers, personal discount)
 * whenever the company, a product or a quantity changes, and hands the result to `apply`.
 */
export function useCustomerPrices(companyId: string | null, currency: string, lines: QuoteLine[], apply: (byKey: Map<string, LinePrice>) => void, enabled = true, contractId?: string | null) {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const sig = JSON.stringify([companyId, contractId, currency, lines.map((l) => [l.key, l.variantId, l.qty])]);
  useEffect(() => {
    if (!enabled || !lines.length) return;
    let live = true;
    const timer = setTimeout(() => {
      void api.post<LinePrice[]>('/prices/quote', { companyId, contractId, currency, items: lines.map((l) => ({ variantId: l.variantId, qty: l.qty })) })
        .then((res) => { if (live) applyRef.current(new Map(lines.map((l, i) => [l.key, res[i]!]))); })
        .catch(() => {});
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [sig, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
}
