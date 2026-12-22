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

describe('textPdf with lines longer than the page', () => {
  const DIGITS_PER_PAGE_WIDTH = 127;
  const linesOf = (pdf: string) => [...pdf.matchAll(/\((.*)\) Tj/g)].map((match) => String(match[1]));

  it('wraps a long line without spaces inside the page and loses no character', () => {
    const long = '0123456789'.repeat(50);
    const lines = linesOf(textPdf([long]).toString('latin1'));
    expect(lines.join('').replaceAll(' ', '')).toBe(long);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(DIGITS_PER_PAGE_WIDTH);
  });

  it('wraps a long line of words and keeps every word in order', () => {
    const words = Array.from({ length: 80 }, (_, i) => `motivo${String(i)}`);
    const lines = linesOf(textPdf([words.join(' ')]).toString('latin1'));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('').replaceAll(' ', '')).toBe(words.join(''));
  });

  it('counts the wrapped lines for the 50 lines of a page', () => {
    const pdf = textPdf(Array.from({ length: 30 }, () => '0'.repeat(240))).toString('latin1');
    const pages = pdf.split('endstream').slice(0, -1);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(linesOf(page).length).toBeLessThanOrEqual(50);
  });
});

describe('toCsv', () => {
  it('quotes commas and quotes and neutralises formulas, but keeps negative numbers', () => {
    expect(toCsv([['a,b', 'say "hi"', '=1+1', '+x', '@y', '-z', '-5']])).toBe(
      `"a,b","say ""hi""",'=1+1,'+x,'@y,'-z,-5\r\n`,
    );
  });
});
