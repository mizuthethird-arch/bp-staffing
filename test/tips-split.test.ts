import { describe, expect, it } from 'vitest';
import { splitTips, toHours, type TipShare } from '../src/domain/tips.js';

const amounts = (shares: TipShare[]) => Object.fromEntries(shares.map((share) => [share.staffId, share.amountCents]));
const total = (shares: TipShare[]) => shares.reduce((sum, { amountCents }) => sum + amountCents, 0);

describe('splitTips', () => {
  it('splits by the hours worked', () => {
    const worked = [
      { staffId: 'ana', minutes: 600 },
      { staffId: 'luis', minutes: 300 },
    ];
    expect(amounts(splitTips(9000, 'hours', worked))).toEqual({ ana: 6000, luis: 3000 });
  });

  it('gives the same to everyone who worked, whatever their hours', () => {
    const worked = [
      { staffId: 'ana', minutes: 600 },
      { staffId: 'luis', minutes: 5 },
    ];
    expect(amounts(splitTips(9000, 'equal', worked))).toEqual({ ana: 4500, luis: 4500 });
  });

  it('gives the cents left to who lost most by rounding, and by id when they tie', () => {
    const equal = ['c', 'a', 'b'].map((staffId) => ({ staffId, minutes: 60 }));
    expect(amounts(splitTips(1000, 'equal', equal))).toEqual({ a: 334, b: 333, c: 333 });
    const byHours = [
      { staffId: 'a', minutes: 1 },
      { staffId: 'b', minutes: 2 },
    ];
    expect(amounts(splitTips(100, 'hours', byHours))).toEqual({ a: 33, b: 67 });
  });

  it('leaves out who has no hours', () => {
    const worked = [
      { staffId: 'ana', minutes: 60 },
      { staffId: 'luis', minutes: 0 },
    ];
    expect(splitTips(1000, 'equal', worked)).toEqual([{ staffId: 'ana', minutes: 60, amountCents: 1000 }]);
  });

  it('gives nothing to nobody', () => {
    expect(splitTips(1000, 'hours', [])).toEqual([]);
  });

  it('always adds up to the total', () => {
    for (let people = 1; people <= 12; people += 1) {
      const worked = Array.from({ length: people }, (_, i) => ({
        staffId: `p${String(i)}`,
        minutes: ((i * 7919) % 4801) + 1,
      }));
      for (const cents of [1, 7, 99, 12_345, 9_999_999]) {
        expect(total(splitTips(cents, 'hours', worked))).toBe(cents);
        expect(total(splitTips(cents, 'equal', worked))).toBe(cents);
      }
    }
  });
});

describe('toHours', () => {
  it('rounds to two decimals', () => {
    expect([toHours(90), toHours(100), toHours(0)]).toEqual([1.5, 1.67, 0]);
  });
});
