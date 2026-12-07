import { describe, expect, it } from 'vitest';
import { toCsv } from '../src/domain/csv.js';
import { textPdf } from '../src/domain/pdf.js';

const BACKSLASH = String.fromCharCode(92);

describe('textPdf', () => {
  it('writes one page for an empty record', () => {
    expect(textPdf([]).toString('latin1')).toContain('/Count 1');
  });

  it('starts a new page every 50 lines with a valid cross-reference table', () => {
    const pdf = textPdf(Array.from({ length: 120 }, (_, i) => `línea ${String(i)}`)).toString('latin1');
    expect(pdf).toContain('/Count 3');
    const xref = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
    expect(pdf).toContain('(línea 119) Tj');
  });

  it('escapes brackets and backslashes and replaces characters outside Latin-1', () => {
    const pdf = textPdf([`a (b) ${BACKSLASH} c 😀`]).toString('latin1');
    expect(pdf).toContain(`(a ${BACKSLASH}(b${BACKSLASH}) ${BACKSLASH}${BACKSLASH} c ?) Tj`);
  });
});

describe('toCsv', () => {
  it('quotes commas and quotes and neutralises formulas, but keeps negative numbers', () => {
    expect(toCsv([['a,b', 'say "hi"', '=1+1', '+x', '@y', '-z', '-5']])).toBe(
      `"a,b","say ""hi""",'=1+1,'+x,'@y,'-z,-5\r\n`,
    );
  });
});
