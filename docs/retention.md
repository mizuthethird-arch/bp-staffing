# Retention of the working-time record

Spanish law (Estatuto de los Trabajadores, art. 34.9) asks every employer to keep a daily record of each
person's working time for four years and to show it to the person, their representatives and the labour
inspection. bp-staffing keeps that record in `staffing.time_entries`.

## What is kept

- Every punch (`clock-in`, `clock-out`) as one row.
- Every correction as a new row that points to the original (`corrects_id`), with who made it (`edited_by`)
  and why (`edit_reason`). The original row is never changed; it is marked `superseded_at`.
- Every correction also writes an `audit.entry` (`timeclock.corrected`) that bp-ops keeps in its audit log.

## When rows are deleted

The service deletes a row only when it ended more than four calendar years ago:

- The age of a row is its `clock_out_at`, or its `clock_in_at` when it was never closed.
- The cutoff is exactly four years before now. On 29 February it is 28 February four years earlier, so the
  cutoff is never later than four years and no row is deleted early.
- Rows at the cutoff or younger are never deleted.

## How it runs

`src/application/retention.ts` (`purgeExpiredEntries`) runs inside the service when it starts and then once
every 24 hours, and logs how many rows it deleted (`time entry retention ran`). There is no route for it and
no other way to delete rows.

## Export for an inspection

`GET /api/v1/timeclock/entries?month=YYYY-MM&format=csv` (or `pdf`) returns the month in Europe/Madrid time
with the correction history. An owner (`schedule.manage`) gets everyone; a staff member gets their own rows.
