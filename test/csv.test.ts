import { describe, expect, it } from 'vitest';
import { toCsv } from '../src/domain/csv.js';

describe('toCsv', () => {
  it('joins cells with commas and rows with CRLF', () => {
    expect(
      toCsv([
        ['id', 'total'],
        ['1', '12.50'],
      ]),
    ).toBe('id,total\r\n1,12.50\r\n');
  });

  it('quotes cells with a comma, a quote or a line break and doubles the quotes', () => {
    expect(toCsv([['a,b', 'say "hi"', 'x\ny']])).toBe('"a,b","say ""hi""","x\ny"\r\n');
  });

  it('quotes commas and quotes and neutralises formulas, but keeps negative numbers', () => {
    expect(toCsv([['a,b', 'say "hi"', '=1+1', '+x', '@y', '-z', '-5']])).toBe(
      `"a,b","say ""hi""",'=1+1,'+x,'@y,'-z,-5\r\n`,
    );
  });

  it.each(['=SUM(A1)', '+1', '@cmd', '-cmd', '\tx', '＝1', '＋1', '－1', '＠cmd'])(
    'stops %j from running as a formula',
    (text) => {
      expect(toCsv([[text]])).toBe(`'${text}\r\n`);
    },
  );

  it.each(['-', '--5', '-5+1', '-2-3', '-5 kg', '-1.2.3', "-1+cmd|' /C calc'!A0"])(
    'treats %j as text, not as a negative number',
    (text) => {
      expect(toCsv([[text]])).toBe(`'${text}\r\n`);
    },
  );

  it.each([
    ['a;b', '"a;b"'],
    ['a\rb', '"a\rb"'],
    ['\r=1', '"\'\r=1"'],
    ['\n=1', '"\'\n=1"'],
    ['=A("b";1)', '"\'=A(""b"";1)"'],
    ['-1;2', '"\'-1;2"'],
    ['-5\n', '"\'-5\n"'],
  ])('quotes %j', (text, cell) => {
    expect(toCsv([[text, 'x']])).toBe(`${cell},x\r\n`);
  });

  it.each([
    ['-5', '-5'],
    ['-5.00', '-5.00'],
    ['-0,5', '"-0,5"'],
  ])('keeps the negative number %j without a quote mark', (text, cell) => {
    expect(toCsv([[text]])).toBe(`${cell}\r\n`);
  });

  it('leaves a sign in the middle as it is', () => {
    expect(toCsv([['Ana-Luz', 'a=b', '1+1', 'ana@example.test']])).toBe('Ana-Luz,a=b,1+1,ana@example.test\r\n');
  });

  it('gives an empty file for no rows', () => {
    expect(toCsv([])).toBe('');
  });
});
