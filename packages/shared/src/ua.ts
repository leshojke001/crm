/**
 * Validation of Ukrainian requisites (official check-digit algorithms).
 */

/** ЄДРПОУ: 8 digits, check digit computed with weights 1..7 or 7,1..6 depending on the code range. */
export function isValidEdrpou(code: string): boolean {
  if (!/^\d{8}$/.test(code)) return false;
  const d = [...code].map(Number);
  const n = Number(code);
  const base = n < 30000000 || n > 60000000 ? [1, 2, 3, 4, 5, 6, 7] : [7, 1, 2, 3, 4, 5, 6];
  const sum = (w: number[]) => w.reduce((s, wi, i) => s + wi * d[i]!, 0);
  let check = sum(base) % 11;
  if (check === 10) {
    check = sum(base.map((w) => w + 2)) % 11;
    if (check === 10) check = 0;
  }
  return check === d[7];
}

/** РНОКПП (individual tax number, used by ФОП): 10 digits with a weighted check digit. */
export function isValidRnokpp(code: string): boolean {
  if (!/^\d{10}$/.test(code)) return false;
  const d = [...code].map(Number);
  const w = [-1, 5, 7, 9, 4, 6, 10, 5, 7];
  const sum = w.reduce((s, wi, i) => s + wi * d[i]!, 0);
  return ((sum % 11) + 11) % 11 % 10 === d[9];
}

/** IBAN (ISO 13616) with the mod-97 check; Ukrainian IBANs are 29 characters. */
export function isValidIban(raw: string): boolean {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  if (iban.startsWith('UA') && iban.length !== 29) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of v) rem = (rem * 10 + Number(digit)) % 97;
  }
  return rem === 1;
}

/** ІПН платника ПДВ: 12 digits. */
export function isValidVatNumber(code: string): boolean {
  return /^\d{12}$/.test(code);
}
