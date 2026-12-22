export type PunchMethod = 'pin' | 'app' | 'owner';

export interface TimeEntry {
  id: string;
  staffId: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  deviceId: string | null;
  method: PunchMethod;
  editedBy: string | null;
  editReason: string | null;
  correctsId: string | null;
  supersededAt: Date | null;
}

export interface Correction {
  clockInAt?: Date;
  clockOutAt?: Date;
  reason: string;
}

export type CorrectionCheck = { ok: true; clockInAt: Date; clockOutAt: Date | null } | { ok: false; message: string };

/** Times of the corrected entry: the given ones over the original's. Refuses a clock-out before the clock-in or a time in the future. */
export function checkCorrection(original: TimeEntry, correction: Correction, now: Date): CorrectionCheck {
  const clockInAt = correction.clockInAt ?? original.clockInAt;
  const clockOutAt = correction.clockOutAt ?? original.clockOutAt;
  if (clockInAt > now || (clockOutAt !== null && clockOutAt > now))
    return { ok: false, message: 'A time cannot be in the future' };
  if (clockOutAt !== null && clockOutAt <= clockInAt)
    return { ok: false, message: 'clock_out_at must be after clock_in_at' };
  return { ok: true, clockInAt, clockOutAt };
}
