# bp-staffing

The staffing service of Bar Praza. It owns the working-time record that Spanish law asks for and, later, the rota and the tips.

## Time clock

- `POST /api/v1/timeclock/clock-in` and `/clock-out`: a person punches with their own PIN, which bp-identity checks. A holder of `schedule.manage` can punch for somebody else with a reason.
- `GET /api/v1/timeclock/entries?month=YYYY-MM`: the record of a month as JSON, CSV or PDF. The CSV and the PDF end with the total hours of each person. Without `schedule.manage` a person sees only their own entries.
- `PATCH /api/v1/timeclock/entries/{id}`: a correction with a reason. It writes a new entry; the original keeps its times and is marked superseded.

Every punch sends `timeclock.punched`, and every change to the record of somebody else is audited. Entries are kept for four years: see `docs/retention.md`.

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/staffing.yaml` in `@barpraza/contracts`.
