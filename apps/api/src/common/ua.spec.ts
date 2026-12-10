import { isValidEdrpou, isValidIban, isValidRnokpp, isValidVatNumber } from '@crm/shared';

/** Builds a valid РНОКПП from 9 digits using the official weights. */
function rnokpp(nine: string) {
  const w = [-1, 5, 7, 9, 4, 6, 10, 5, 7];
  const s = w.reduce((acc, wi, i) => acc + wi * Number(nine[i]), 0);
  return nine + String((((s % 11) + 11) % 11) % 10);
}

describe('Ukrainian requisites', () => {
  it('ЄДРПОУ check digit (real codes of public companies)', () => {
    expect(isValidEdrpou('14360570')).toBe(true); // АТ КБ «ПриватБанк»
    expect(isValidEdrpou('00032129')).toBe(true); // АТ «Ощадбанк»
    expect(isValidEdrpou('14360571')).toBe(false);
    expect(isValidEdrpou('1436057')).toBe(false);
  });
  it('РНОКПП check digit', () => {
    const ok = rnokpp('312450789');
    expect(isValidRnokpp(ok)).toBe(true);
    expect(isValidRnokpp(ok.slice(0, 9) + String((Number(ok[9]) + 1) % 10))).toBe(false);
    expect(isValidRnokpp('12345')).toBe(false);
  });
  it('IBAN mod-97 and Ukrainian length', () => {
    expect(isValidIban('UA21 3223 1300 0002 6007 2335 6600 1')).toBe(true);
    expect(isValidIban('UA213223130000026007233566002')).toBe(false);
    expect(isValidIban('DE89370400440532013000')).toBe(true);
    expect(isValidIban('UA2132231300000260072335660')).toBe(false);
  });
  it('VAT number is 12 digits', () => {
    expect(isValidVatNumber('143605704658')).toBe(true);
    expect(isValidVatNumber('1436057046')).toBe(false);
  });
});
