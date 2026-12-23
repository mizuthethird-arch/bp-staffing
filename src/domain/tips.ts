export type TipRule = 'hours' | 'equal';

export interface WorkedTime {
  staffId: string;
  minutes: number;
}

export interface TipShare extends WorkedTime {
  amountCents: number;
}

/**
 * Splits the total among everyone who worked, by their minutes or in equal parts. The shares add up to the
 * total exactly: the cents left by rounding down go one by one to those who lost the largest fraction.
 */
export function splitTips(totalCents: number, rule: TipRule, worked: readonly WorkedTime[]): TipShare[] {
  const people = worked
    .filter(({ minutes }) => minutes > 0)
    .map((person) => ({ ...person, weight: rule === 'hours' ? person.minutes : 1 }));
  const totalWeight = people.reduce((sum, { weight }) => sum + weight, 0);

  const shares = people.map(({ staffId, minutes, weight }) => ({
    staffId,
    minutes,
    amountCents: Math.floor((totalCents * weight) / totalWeight),
    lost: (totalCents * weight) % totalWeight,
  }));
  const leftCents = totalCents - shares.reduce((sum, { amountCents }) => sum + amountCents, 0);
  const byLoss = [...shares].sort((a, b) => b.lost - a.lost || (a.staffId < b.staffId ? -1 : 1));
  const luckyIds = new Set(byLoss.slice(0, leftCents).map(({ staffId }) => staffId));

  return shares.map(({ staffId, minutes, amountCents }) => ({
    staffId,
    minutes,
    amountCents: amountCents + (luckyIds.has(staffId) ? 1 : 0),
  }));
}

export function toHours(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}
