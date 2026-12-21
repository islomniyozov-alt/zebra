# Dushanbe office — brief

_Owner's brief, 2026-12-17. Written by the second session on `work/second`,
before the code. TMS-DESIGN-SYSTEM.md v11.68 carries the screen rules (§6.12)
and the route matrix's Office column (§6.8); this file carries the scope, the
data, the decisions taken to build it, and what is flagged._

**What it is.** A separate cash book for the Tajikistan side of the business:
the office's own expenses and the pay of the people who work in it, in
somoni (TJS) with the dollar figure beside it. It is kept APART from
Accounting, which is the US side's money — invoices, payments, settlements,
driver pay. Nothing in one appears in the other.

---

## 1. Scope (the owner's words, numbered as given)

1. A sidebar group **Dushanbe office** (RU **Офис в Душанбе**) with three
   pages: **Expenses**, **Staff pay**, **Summary**.
2. A new membership role **OFFICE** ("Office"). It sees this section and
   nothing else. OWNER and ADMIN also see it; ACCOUNTING and DISPATCH do
   not. OWNER and ADMIN assign it in Admin → Users like any other role, under
   the same rules: never yourself, never the last OWNER, never to or from
   DRIVER. One migration adds the enum value; Islom applies it to production.
3. **Expenses**: date, category, description, paid to (optional free text),
   amount in TJS, rate (TJS per USD, prefilled with the last rate used), the
   USD figure computed and STORED on the row, and who entered it. A list with
   a From – To date range, a category filter, search, Export CSV, edit and
   delete. Delete is soft and audited.
   Categories: Rent, Utilities, Internet/phone, Office supplies,
   Coffee/kitchen, Equipment, Transport, Other.
4. **Staff pay**: a small list of people (name; team — Dispatch, Accounting,
   Safety, Fleet, Updater, Other; active flag). They are NOT Zebra users and
   NOT drivers. Payment rows: person, date, TJS, rate, USD, note. The same
   list controls as Expenses.
5. **Summary**: a month-by-month table over a chosen range — total TJS and
   USD, split by expense category and by staff team — and a 12-month view.
   Export CSV.
6. Nothing here touches settlements, invoices, driver pay, loads or
   Accounting's exports, and no Dushanbe office row appears in an Accounting
   report.

**Rules given with it:** one predicate per behaviour; agreement tests with
both sides above zero; every guard watched failing; role isolation tests —
OFFICE reaches no other route, ACCOUNTING reaches none of these. The rate is
above zero. TJS and USD are both stored and never recomputed later. A date
typed as 12/17/2026 is accepted. Doc first, then code. Built on
`work/second`; the chain stops at dev.

---

## 2. The data (migration 79)

Three tables, two enums, one enum value. All three tables carry
`organizationId` behind row-level security (ENABLE + FORCE, the
`org_isolation` policy every tenant table has), and each gets a row in
`tests/integration/fixtures.ts` in the same commit (AGENTS.md).

| table                | columns                                                                                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OfficeExpense`      | `date` (DATE), `category` (`OfficeExpenseCategory`), `description`, `paidTo?`, `amountTjsDirams`, `rateTjsPerUsd4`, `amountUsdCents`, `enteredByUserId?`, `deletedAt?`, `deletedByUserId?`, `createdAt`, `updatedAt` |
| `OfficeStaff`        | `name`, `team` (`OfficeTeam`), `active` (default true), `createdAt`, `updatedAt`                                                                                                                                     |
| `OfficeStaffPayment` | `staffId` → `OfficeStaff` (NO ACTION), `date` (DATE), `amountTjsDirams`, `rateTjsPerUsd4`, `amountUsdCents`, `note?`, `enteredByUserId?`, `deletedAt?`, `deletedByUserId?`, `createdAt`, `updatedAt`                 |

- `Role` gains `OFFICE`. It is added LAST in the migration and nothing in the
  migration uses it — Postgres refuses a new enum value used in the
  transaction that adds it (migrations 61 and 62 did the same).
- `OfficeExpenseCategory`: `RENT`, `UTILITIES`, `INTERNET_PHONE`,
  `OFFICE_SUPPLIES`, `COFFEE_KITCHEN`, `EQUIPMENT`, `TRANSPORT`, `OTHER`.
- `OfficeTeam`: `DISPATCH`, `ACCOUNTING`, `SAFETY`, `FLEET`, `UPDATER`,
  `OTHER`.
- ADDITIVE. Nothing is dropped, narrowed or defaulted on an existing table,
  so no writer grep is owed.

---

## 3. Decisions taken to build it

Each is a call the brief left open. Any of them is one ruling away from
changing.

**D1 — Money is integers, in each currency's own minor unit.** TJS is
stored in dirams (1 somoni = 100 dirams), USD in cents, the rate in
ten-thousandths of a somoni per dollar (10.94 → `109400`). The rate takes up
to four decimal places and must be above zero; anything else is refused by
name on the form. `amountUsdCents` = dirams × 10,000 ÷ rate, rounded half-up
— computed in ONE function (`officeUsdCents`, `src/lib/office-money.ts`) at
the moment of saving, and stored.

**D2 — "Never recomputed later" means the stored USD is the number.** The
lists, the totals, the Summary and every CSV read `amountUsdCents` from the
row; nothing re-derives it from the rate. Editing a row is a new save: the
USD is computed again from THAT row's own TJS and rate as submitted, the old
and new values land in the audit row, and no other row moves.

**D3 — "The last rate used" is the most recently ENTERED live row's rate,
across expenses and staff payments both.** By `createdAt`, not by the
row's date: back-dating a March expense today does not make March's rate
the default. A deleted row is not "used". With no rows at all the field is
empty and must be typed. One reader, `lastOfficeRate`, used by both forms.

**D4 — Dates are typed** (`normalizeTypedDate`): 12/17/2026, 12/17/26,
2026-12-17 and the other forms every Zebra date field takes. Stored as a
DATE, never a time.

**D5 — Delete is soft and audited.** `deletedAt` and `deletedByUserId` are
set by an update, and the audit extension writes its row as it does for
every soft delete in Zebra: action `DELETE` (`actionFor`, `audit.ts`), with
`deletedAt` in its changes and the person who deleted it. Every
reader excludes deleted rows through ONE predicate (`liveOfficeRow`). No
restore screen in this step; the row and its audit trail remain.

**D6 — A person on the staff list is never deleted, only made inactive.**
Their payments are history, so `OfficeStaffPayment.staffId` is NO ACTION —
not RESTRICT, which is checked mid-cascade and could stop the
organization's own delete. An
inactive person is left out of the "who was paid" picker on a NEW payment
and stays everywhere else — the list, the filter, the Summary, an edit of an
old payment. Staff carry no link to `User` or `Driver` by design.

**D7 — One permission resource, `office`, with read, create, update, delete
and export.** OFFICE holds exactly those five and NOTHING ELSE — not even
`company:read`, which the shell stopped needing in v10.93. That is what
makes "sees only this section" true at every route rather than only in the
sidebar: every other page asks for a permission OFFICE does not hold, and
answers 404. OWNER and ADMIN hold `office` through EVERYTHING. MANAGER,
DISPATCHER, ACCOUNTING and DRIVER do not hold it. `/account` (everyone's own
account) is the one other page OFFICE reaches, as every role does.

**D8 — An OFFICE member lands on Expenses.** Sign-in sends OFFICE to
`/office/expenses`; `/dashboard` (and `/`, which redirects there) sends an
OFFICE session on to the same place instead of a 404. One function decides
the landing (`landingFor`, `permissions.ts`), and the sign-in action and the
dashboard both ask it.

**D9 — OFFICE is granted from `/users` like any other role.** It joins
`grantableRoles` for OWNER and ADMIN; the three refusals in
`changeUserRole` (yourself, the last OWNER, to or from DRIVER) apply to it
unchanged, because they are written about roles in general.

**D10 — The lists.** Newest first. From – To by the row's date with the
same presets as every other list (Today, This week, Last week, This month;
`DateRangeFilter`). Expenses filter by category; Staff pay by team and by
person. Search covers the description, paid to and note fields and the
person's name. 50 rows a page. A totals line gives TJS and USD for the
FILTERED set, every page of it. Export CSV takes the same filters and
returns every page of the filtered set (§7.1.5), money as plain numbers, the
category and team as codes.

**D11 — Staff pay is one page with two tabs**: Payments (the default) and
People (the staff list: add, rename, change team, active on/off).

**D12 — Summary.** Rows are calendar months by the row's date. The default
range is the 12-month view — this month and the eleven before it — which is
also a preset beside the From – To. Columns: month, total TJS, total USD,
then one column per expense category and one per staff team — on screen as
three tables (totals, by category, by team), because §7.1.7 caps a table at
nine columns and the split is fifteen. The split columns show USD by default
and TJS with `?cur=tjs`, a toggle on the page; the CSV is one file with both
currencies for every column. A month with nothing in it
is a row of zeros, not a missing row, so a year reads as twelve lines.

**D13 — Kept apart in the code too.** The tables are read only by
`src/lib/office*.ts`, and those are imported only from
`src/app/(app)/office/**`, the integration tests and the fixture. The
office modules import nothing from settlements, invoices, payments, loads,
driver pay or `accounting-grids`. The section has export routes of its own
under `/office/*/export`; `/exports` (Accounting's) does not know these
grids exist. `tests/office-isolation.test.ts` holds both directions by
reading the source.

---

## 4. Acceptance

- [ ] Migration 79 applied to dev; its file pushed before any CI run.
- [ ] A fixture row for each of the three tables;
      `tests/isolation-coverage.test.ts` green.
- [ ] `permissionsOf(OFFICE)` is exactly the five `office:*` permissions;
      ACCOUNTING, MANAGER, DISPATCHER and DRIVER hold none of them.
- [ ] Every `page.tsx` and export route outside `/office` and `/account`
      asks for a permission that is not `office` — walked from the source, so
      OFFICE reaches none of them; every page and export route under `/office`
      asks for `office`.
- [ ] §6.8 has an Office column and a row for each new route, and the test
      holds the column against the source walk.
- [ ] OFFICE in the `/users` role select for OWNER and ADMIN; the integration
      test changes a member to OFFICE and back.
- [ ] USD = TJS ÷ rate, half-up, stored; a rate of 0, a negative or a
      fifth decimal is refused by name; 12/17/2026 saves as 2026-12-17.
- [ ] Agreement: the Summary's total for a range equals the sum of the
      Expenses list plus the Staff pay list over the same range, in TJS and
      in USD, with both sides above zero; the category split sums to the
      expense total, and the team split to the staff total.
- [ ] A deleted expense or payment leaves every list, total, Summary and
      CSV, and its audit row names who deleted it.
- [ ] No Dushanbe office figure in any Accounting report or export.
- [ ] EN and RU labels for every word on the three pages.

---

## 5. Flags

1. **The live sweep does not hold the Office column yet.** `scripts/sweep.mjs`
   signs in as one dev check account per role (§6.8, v11.65), and an OFFICE
   check account needs `SEED_CHECK_OFFICE_EMAIL` / `_PASSWORD` in `.env` and
   in the repository's secrets, then a seed on dev. Adding `office` to the
   sweep before they exist would turn every CI run NOT OK on "NO office
   CHECK ACCOUNT". Until then the Office column is held by the source walk
   (§4, fourth box) and by `can()`, not by a signed-in request. Adding it is
   three lines and two secrets — the owner's to set.
2. **Production needs migration 79 before the code.** The role select offers
   OFFICE and the pages read the three tables; on production without the
   migration, `/users` and `/office/*` would fail. The chain stops at dev
   regardless; the production dispatch waits for the apply.
3. **The rate is entered, not fetched.** No exchange-rate feed is read; the
   person entering the row types the rate they paid at. A feed would be a
   third party in the request path (TMS: claim → call → write) and was not
   asked for.

---

## 6. The rework — employees, advances, monthly pay (owner's brief, 2026-12-17, after `eae4b04`)

_Owner's second brief the same day. It REPLACES Staff pay (§1 item 4, D3,
D6, D11) and the per-entry rate (§1 item 3, D1's "rate on the row as
typed"); everything else above still holds. TMS-DESIGN-SYSTEM.md v11.72
carries the screens (§6.12) and the routes (§6.8)._

### 6.1 Scope (the owner's words, numbered as given)

1. **Employees first.** A page "Employees": name, team (Dispatch /
   Accounting / Safety / Fleet / Updater / Other), monthly salary in TJS,
   start date, active. Opening an employee shows their ledger: salary
   months, advances, payments, running balance.
2. **Cash advances.** An "Advances" entry: employee, date, amount, currency,
   note. Advances are deducted from that month's salary automatically; if
   advances exceed the salary, the remainder carries to the next month.
3. **Monthly pay view** ("Pay", one row per active employee for a chosen
   month): salary − advances this month − carry-over = net to pay; paid so
   far; remaining. "Record payment" from the row: date, amount, currency,
   note. The month is settled when remaining = 0.
4. **Currency on every money entry** (expenses, advances, payments): one
   Amount field with a TJS/USD dropdown, TJS by default. ONE TJS-per-USD
   rate lives in Settings → Dushanbe office; OWNER and ADMIN set it, and its
   history is kept. Each row stores the amount, the currency, the rate in
   force on its date, and the TJS and USD values; nothing is recomputed
   later. The per-entry rate box is removed.
5. **Expenses** keeps its categories, filters, search and Export CSV; its
   add form becomes date, category, description, paid to, amount + currency.
6. **Summary**, by month: salaries owed, advances, salary paid, expenses by
   category, total office cost — in TJS and USD.
7. OFFICE, OWNER and ADMIN enter everything here; ACCOUNTING and DISPATCH
   see none of it. Old Staff pay rows migrate into payments against
   employees, the employees made from the staff list.
8. **Addendum 2.** The team list is Dispatch, Updater, Fleet, Accounting,
   Safety, Cleaning, Other (replacing the earlier list). OWNER and ADMIN can
   add a team later from Settings → Dushanbe office, without a code change.

The rules are §1's: one predicate per behaviour, agreement tests with both
sides above zero, guards watched failing, role isolation tests, 12/17/2026
accepted.

### 6.2 The data (migration 81)

ONE migration, additive, applied to dev only after production has received
the code before it (AGENTS.md deploy order: production first, THEN the next
migration).

| change                      | what                                                                                                                                                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OfficeCurrency` (new enum) | `TJS`, `USD`                                                                                                                                                                                                                                   |
| `OfficeRate` (new table)    | `effectiveFrom` (DATE), `rateTjsPerUsd4` (CHECK > 0), `setByUserId?`, `createdAt`. Append-only: a new rate is a new row; nothing edits or deletes one.                                                                                         |
| `OfficeSalary` (new table)  | `staffId` → `OfficeStaff` (NO ACTION), `fromMonth` (DATE, the first of a month — CHECK), `amountTjsDirams` (CHECK ≥ 0), `createdAt`, `updatedAt`; UNIQUE (`staffId`, `fromMonth`).                                                             |
| `OfficeAdvance` (new table) | `staffId` → `OfficeStaff` (NO ACTION), `date`, `currency`, `amountMinor`, `rateTjsPerUsd4`, `amountTjsDirams`, `amountUsdCents`, `note?`, `enteredByUserId?`, `deletedAt?`, `deletedByUserId?`, `createdAt`, `updatedAt`.                      |
| `OfficeCustomTeam` (new)    | `name` (UNIQUE per organization), `createdByUserId?`, `createdAt`. A team OWNER or ADMIN added in Settings (R10).                                                                                                                              |
| `OfficeStaff` (kept)        | gains `startDate` (DATE); its `team` enum column becomes `teamKey` (TEXT), and the `OfficeTeam` enum is dropped (R10). The table keeps its name — it IS the employee list, and keeping it means the old rows are the employees without a copy. |
| `OfficeStaffPayment` (kept) | gains `currency` (default `TJS`), `amountMinor`, `payMonth` (DATE, the first of a month — CHECK). These rows are the payments against employees.                                                                                               |
| `OfficeExpense` (kept)      | gains `currency` (default `TJS`) and `amountMinor`.                                                                                                                                                                                            |

The three new tables carry `organizationId` behind row-level security
(ENABLE + FORCE, `org_isolation`), each with its fixture row in the same
commit.

**The old rows, moved by the migration itself:** every `OfficeStaff` row
gets `startDate` = its earliest payment's date, or the day it was created if
it has none, and one `OfficeSalary` row of 0 from that month — the salary
was never recorded, so the migration does not invent one; the owner sets
it on the employee. Every payment and expense gets `currency` = TJS,
`amountMinor` = its TJS amount, and a payment `payMonth` = the month of its
date. Each organization with office rows gets ONE `OfficeRate`: the rate
on its most recently entered row, effective from its earliest row's date,
so an entry dated inside the old history has a rate in force. On dev at
the time of writing all three old tables are EMPTY (read 2026-12-17), and
production received migration 79 the same evening; whatever office rows it
holds when 81 is applied are moved the same way, by the migration.

ADDITIVE but for one column: `OfficeStaff.team` and its enum become
`teamKey`, the old value copied as text (every old code is a built-in code
of the same name), with the grep that proves nothing else reads the enum in
the migration's comment. No default, constraint or index is removed. The new NOT NULL columns on old tables are filled by the migration
before the constraint, and every writer in `src/lib/office.ts` sets them.

### 6.3 Decisions taken to build it

**R1 — The rate in force on a date** is the `OfficeRate` row with the
latest `effectiveFrom` on or before that date, the newest entered if two
share the day. ONE function (`rateInForce`). An entry dated before every
rate is refused by name ("No TJS-per-USD rate is in force on that date —
OWNER or ADMIN sets it in Settings → Dushanbe office"), never saved at some
other rate. Setting a rate is `organization:update` (OWNER, ADMIN), on the
Settings page, beside the authority settings; OFFICE reads the rate in
force on every form and cannot set it. Settings shows the history, newest
first.

**R2 — One amount, its currency, both figures stored.** A TJS entry of
1,094.00 at 10.94 stores `amountMinor` 109400 dirams, `amountTjsDirams`
109400 and `amountUsdCents` = 10000. A USD entry of 100.00 stores
`amountMinor` 10000 cents, `amountUsdCents` 10000 and `amountTjsDirams` =
cents × rate ÷ 10,000, half-up. Both conversions live in money.ts, the one
module that rounds, and are called at saving only (`officeAmounts`).
Editing an expense is a new save at the rate in force on its (possibly new)
date — the audit row keeps the old figures.

**R3 — Salary has a history (`OfficeSalary`).** The employee form's monthly
salary is the salary from the START month for a new employee, and from the
CURRENT month (Dushanbe) when an existing employee's salary is changed —
earlier months keep the figure they were owed at. Deactivating writes a
salary of 0 from NEXT month (this month is still owed); activating again
writes the last non-zero salary from this month. So a month owes the salary
in force for it, and nothing about a past month moves when today's salary
does. A month before the start month owes nothing.

**R4 — Which month an entry belongs to.** An advance belongs to the month
of its date. A payment belongs to the month it was recorded FOR
(`payMonth`): "Record payment" on February's row pays February even when it
is handed over on March 3rd.

**R5 — The month's arithmetic, ONE function (`payMonthLine`)**, in TJS
dirams, for one employee and one month:

    carry-in    = the previous month's carry-out (0 before the first month)
    net to pay  = max(0, salary − advances − carry-in)
    remaining   = max(0, salary − advances − carry-in − paid)
    carry-out   = max(0, advances + carry-in + paid − salary)
    settled     = salary > 0 and remaining = 0

An advance (or a payment) beyond the month's salary carries to the next
month as carry-over, as the brief says; an unpaid remainder does NOT roll
forward into next month's row — it stays the month's own remaining, and the
employee's running balance carries it. **Running balance** after a month =
every salary owed so far − every advance − every payment, in TJS: positive,
the office owes the employee; negative, the employee owes the office. The
ledger, the Pay view and the Summary all read `payMonthLine`, so a month's
figures are the same number on all three.

**R6 — The Pay view's rows** are every ACTIVE employee, plus any inactive
one with a salary, an advance or a payment in that month (so paying out a
leaver's last month is possible). The month is `?month=YYYY-MM`, this
month in Dushanbe by default. "Record payment" opens the form on the row,
prefilled with the remaining amount in TJS. Status: Settled / Open.

**R7 — The Summary**, one line per month: Salaries owed, Advances, Salary
paid, Expenses, Total office cost — and the eight expense categories in a
second table (§7.1.7's nine-column cap). **Total office cost = salaries
owed + expenses**: advances and payments are cash against what is owed, and
adding them as well would count the same somoni twice. Salaries owed in USD
is the month's TJS at the rate in force on the month's last day (the only
figure here not stored on a row, because a salary is not an entry); every
other USD figure is a sum of stored cents. The split by staff team is
dropped — the brief's list does not have it. One currency on screen at a
time (TJS by default, a toggle for USD); the CSV carries both.

**R8 — Pages and routes.** The group becomes Expenses (`/office/expenses`),
Employees (`/office/employees`, and `/office/employees/[id]` for the
ledger), Advances (`/office/advances`), Pay (`/office/pay`), Summary
(`/office/summary`). Staff pay (`/office/staff`) and its export are
removed. Exports: Expenses and Summary keep theirs. OFFICE still lands on
Expenses.

**R9 — Deletes.** Advances and payments are soft-deleted like expenses
(`liveOfficeRow`, audited as DELETE), from the employee's ledger and from
the Advances list. No edit for an advance or a payment in this step — a
wrong one is deleted and entered again, which keeps each figure's rate the
one in force when it was saved.

**R10 — Teams (addendum 2).** The seven built-in teams — DISPATCH, UPDATER,
FLEET, ACCOUNTING, SAFETY, CLEANING, OTHER, in that order — are code
(`OFFICE_TEAMS`), translated EN and RU. A team added in Settings is an
`OfficeCustomTeam` row with the name as typed (unique in the organization,
case-insensitively; blank refused). An employee's `teamKey` is a built-in
code or an added team's id, and ONE function (`officeTeamKey`) decides
whether a key is valid here. The team select lists the built-ins but OTHER,
then the added teams by name, then OTHER. No team is renamed or deleted in
this step. Adding one is `organization:update` (OWNER, ADMIN), beside the
rate. The old enum's values are all built-in codes, so the old rows keep
their teams; the old list's order (Dispatch, Accounting, Safety, Fleet,
Updater, Other) gives way to the owner's.

### 6.4 Acceptance

- [ ] Migration 81 applied to dev after production has received
      `eae4b04` or later; its file pushed before any CI run.
- [ ] A fixture row for `OfficeRate`, `OfficeSalary`, `OfficeAdvance`;
      `tests/isolation-coverage.test.ts` green.
- [ ] An entry with no rate in force is refused by name; a TJS entry and a
      USD entry each store both figures at the rate in force on their date;
      a rate of 0 is refused.
- [ ] `payMonthLine`: an advance above the salary carries the excess to the
      next month and nothing more; a payment to remaining 0 settles the
      month.
- [ ] Agreement, both sides above zero: the Summary's salaries owed,
      advances and salary paid for a month equal the Pay view's column
      totals for that month; its expenses equal the Expenses list's total
      over the month; the employee ledger's running balance equals owed −
      advances − paid over the same months.
- [ ] OFFICE reaches the five routes and `/office/employees/[id]` and no
      other; ACCOUNTING and DISPATCHER reach none of them; OFFICE cannot set
      the rate.
- [ ] The team select offers the seven built-ins in the owner's order and
      every added team; adding a team in Settings needs no code; a key that is
      neither is refused; OFFICE cannot add one.
- [ ] EN and RU labels for every word on the five pages and the Settings
      section.

### 6.5 Flags

4. **81 follows production.** Production received migrations 79 and 80
   and `eae4b04` on 2026-12-17 (the other session's dispatch). 81 is
   applied to dev and pushed only after that deploy's drift and sign-in
   check report, by AGENTS.md's order.
5. **Migrated employees owe 0 a month** until their salary is entered (R3,
   §6.2); their old payments then read as paid against nothing, a negative
   balance, until it is.

## 7. Overview and the cash fund (owner's brief, 2026-12-19, after `4efce68`)

_TMS-DESIGN-SYSTEM.md v11.73 carries the screen (§6.12) and the routes
(§6.8)._

### 7.1 Scope (the owner's words, numbered as given)

1. **Sidebar:** "Dushanbe office" itself is the link and opens the overview
   (today's Summary page, renamed "Overview"). Remove the separate
   "Summary" item. Sub-items stay: Expenses, Employees, Advances, Pay.
   Office role lands on Overview too.
2. **Cash fund.** New entry "Funding": date, amount + currency (TJS/USD,
   saved at the rate for its date), brought by (free text), note.
   Owner/Admin only — Office role neither sees nor enters funding.
   Overview gets, for Owner/Admin only, a "Cash" block at the top: total
   funded, total spent (expenses + advances + salary payments), reserve =
   funded − spent, in TJS and USD, with the same figures per month in the
   monthly table (funded / spent / reserve at month end). A funding list
   page under Overview (Owner/Admin) with edit, soft delete, Export CSV.
   Office role's Overview is unchanged (no cash block, no funding).

Guards asked for: reserve equals funded − spent for every date range; an
advance later deducted from salary is not counted twice in "spent"; Office
cannot reach the funding routes.

### 7.2 The data (migration 82)

`OfficeFunding`: date, the stored amounts every office entry carries
(currency, amount as entered, rate in force, TJS and USD figures — §6 R2),
`broughtBy` and `note` (both optional text), who entered it, soft delete.
Row-level security as every office table; a fixture row in
`tests/integration/fixtures.ts`.

### 7.3 Decisions taken to build it

- **F1. `/office` is Overview**; `/office/summary` and its export are
  removed, not redirected — the sidebar was the only way in. The export
  moves to `/office/export`. The group heading carries the link; the four
  entries stay beneath it.
- **F2. Its own permission, `office.funding`.** OWNER and ADMIN hold it
  through EVERYTHING; OFFICE holds only the five `office:*`. Every funding
  page, action and export asks for it, and Overview asks for it before it
  reads a funding row — the block is absent from OFFICE's payload, not
  hidden.
- **F3. Spent is cash out, each on its own date.** Expenses on their date,
  advances on the day given, salary payments on the day PAID (not the
  month they are for). A salary payment is the Pay row's remaining — the
  salary already less the month's advances — so the advance is counted
  once. Salaries owed are not cash and are not spent.
- **F4. Reserve = funded − spent, everything up to a date.** The block is
  over everything entered (cash on hand); a month's reserve is through its
  last day (clipped to the range); the closing row is the range's funded
  and spent and the reserve at its end. Each currency is the stored
  figures summed — USD at each entry's own rate, never re-converted.
- **F5. Brought by is optional**, like Paid to on an expense: the brief
  calls it free text and names no refusal.
- **F6. The cash table is a table of its own** — Month, Funded, Spent,
  Reserve — not three more columns on the Summary's, which is at six of
  §7.1.7's nine. The Overview CSV is unchanged for every role; funding has
  its own CSV.

### 7.4 Acceptance

- [ ] The heading opens `/office`; Summary is not an entry; OFFICE lands
      on `/office`.
- [ ] `tests/office-cash.test.ts`: reserve = funded − spent for the block
      and for every month line and closing row over five ranges, in both
      currencies; salary 1,000 with an advance of 300 paid at its
      remaining 700 is 1,000 spent, the advance in its month and the
      payment in the month it was paid.
- [ ] OFFICE does not hold `office.funding`; every funding route asks for
      it; §6.8 says refuse for OFFICE on each; the integration suite
      refuses OFFICE's funding write.
- [ ] EN and RU for every new word.

## 8. One item, one page, two tabs (owner's brief, 2026-12-20, after `777483a`)

_TMS-DESIGN-SYSTEM.md v11.77 carries the screen (§6.12) and the routes
(§6.8)._

### 8.1 Scope (the owner's words, numbered as given)

1. **Sidebar:** ONE item, "Dushanbe office". The sub-items Expenses,
   Employees, Advances, Pay and Funding are removed. One page with two
   tabs.
2. **Tab 1 "Cash book" (default).**
   - Top: three totals — Cash in, Spent, Cash left — in TJS with USD
     under, for the chosen range (default all time; the Date filter as
     elsewhere).
   - One button "Add record" → a single form with Type: Cash in / Expense
     / Advance / Salary payment. The fields change with the type (Cash in:
     brought by, note; Expense: category, description, paid to; Advance:
     employee, note; Salary payment: employee, month, note). Every type:
     date, amount + TJS/USD dropdown.
   - One ledger table of all records newest first: date, type, who/what,
     category or employee, amount, running "cash left". Filters: type
     chips, employee, category, search. Edit / delete on the row. Export
     CSV.
   - Office role sees Expense / Advance / Salary payment and the Spent
     total but NOT Cash in rows, and not the Cash in / Cash left totals.
3. **Tab 2 "Employees":** the list (name, team, title, salary, active,
   balance) with Add employee; opening one shows the ledger (advances,
   payments, months) and this month's salary − advances − paid =
   remaining, with "Record payment". No separate Pay page — the month view
   lives there.
4. Data model unchanged (same tables; a migration only if a view needs
   it). Keep every existing guard.

### 8.2 The data (migration 85)

`OfficeStaff.title` — optional text, the employee's title ("Dispatcher",
"Night updater"). The only change: §8.1.3 names a column the table did not
have. Nullable and additive, so no writer has to set it and no default is
removed.

### 8.3 Decisions taken to build it

- **G1. One route.** `/office` is the page; `?tab=employees` is the second
  tab; an employee opens at `/office/employees/[id]` as before. Expenses,
  Advances, Pay, Funding and the employee list at `/office/employees` are
  removed — not redirected, as F1 did for `/office/summary`: the sidebar
  was the only way in. `/office/export` is the Cash book's CSV; the
  Expenses and Funding exports are removed.
- **G2. The four types are the four tables.** Cash in is `OfficeFunding`,
  Expense `OfficeExpense`, Advance `OfficeAdvance`, Salary payment
  `OfficeStaffPayment`. "Add record" posts to the one action for its type;
  every rule those writes had — the rate in force on the date, an advance
  only to an active employee, a payment FOR a month whatever its date —
  stands unchanged.
- **G3. Cash in stays `office.funding`** (F2). OFFICE's Cash book never
  reads a funding row: no Cash-in rows, no Cash in chip, no Cash in or
  Cash left total and no Cash left column in its payload or its CSV — not
  hidden, absent. OFFICE's Type select has three types.
- **G4. Spent is F3's**: expenses, advances and salary payments, each on
  its own date (a payment on the day PAID). An advance later deducted from
  salary is counted once.
- **G5. Cash left = Cash in − Spent over the range**, so the three totals
  always add up on screen. Over all time — the default — it is the cash on
  hand. The totals follow the range only; a type, employee, category or
  search filter narrows the table, not the totals.
- **G6. The running Cash left** on a row is the cash on hand after that
  record: everything in less everything out, over EVERY live record in date
  order and then entry order — not over the filtered set, so a filter
  never changes a row's figure. TJS with USD under, each the stored
  figures summed.
- **G7. Who / what and Category or employee.** Cash in: brought by, then
  the note · —. Expense: the description, then paid to · the category.
  Advance: the note · the employee. Salary payment: "for YYYY-MM", then the
  note · the employee. The Amount column is the amount as entered with its
  currency, the other currency's stored figure under it.
- **G8. Advances and salary payments become editable.** §6 R9 had "a wrong
  one is deleted"; the owner now asks for Edit on every row. Editing
  re-reads the rate in force on the (new) date. The active-employee rule
  is asked of a new advance and of an advance moved to another employee,
  not of an edit that keeps its employee — a leaver's old advance can be
  corrected.
- **G9. The employee page carries the month.** `?month=YYYY-MM`, this
  month by default, with the months either side: Salary, Advances,
  Carry-in, Net, Paid, Remaining, and Settled at 0 — `employeeMonth`, the
  line the Pay page read. "Record payment" opens the form there, prefilled
  with the remaining amount, for that month. The ledger and the entries
  follow, as before.
- **G10. Overview's month tables are retired** with Overview: the
  brief asks for one page with two tabs and names neither. Every figure
  they showed is still in the books (§6 R7's salaries owed is the
  employees' ledgers). Flagged in §8.5.
- **G11. Filters.** Date From – To with the presets (§7.4.1), type chips
  (one or several), an employee select, a category select, and the search
  bar (§7.4) over who/what, the employee's name and the amounts. 50 rows a
  page, newest first. Export is the filtered set, every page.

### 8.4 Acceptance

- [ ] The sidebar shows one Dushanbe office item; none of the five
      sub-items; it opens `/office`, lit there and on an employee.
- [ ] `tests/office-cash.test.ts`: Cash left = Cash in − Spent for the
      totals over five ranges in both currencies; each row's running Cash
      left equals everything in less everything out through it, whatever
      the filter; an advance deducted from salary is spent once.
- [ ] One predicate: the page and the CSV both read `cashBookList`;
      agreement test with both sides > 0.
- [ ] OFFICE: no funding read on `/office` or `/office/export` (source
      walk), no Cash-in row or total in its payload (integration), its
      Cash-in write refused.
- [ ] The removed routes are gone from the source and from §6.8.
- [ ] Advance and salary payment edit: integration, both refusals kept.
- [ ] EN and RU for every new word.

### 8.5 Flags

- **The monthly Summary is retired (G10).** The owner asked for it twice
  (§1.5, §6 R7). If it is still wanted, it is a third tab, not a page.
- **R9 is reversed (G8)**: advances and payments are edited, not only
  deleted.

## 9. A plain Cash book, and categories in Settings (owner's brief, 2026-12-21, after `2602428`)

_TMS-DESIGN-SYSTEM.md v11.79 carries the screen (§6.12)._

### 9.1 Scope (the owner's words, numbered as given)

1. **Cash book — simplify the main screen.** Remove the Type / Employee /
   Category chip rows from the page. Keep only: the two tabs, the search
   bar, the three totals, Add record, and the ledger.
2. Put Date, Type, Employee and Category filters behind one **"Filters"**
   button (the same pattern as Batches → Filters), closed by default.
3. **Employees are managed only on the Employees tab** (add, edit, make
   inactive). No employee controls on the Cash book.
4. **Expense categories are edited in Settings → Dushanbe office**
   (rename, add, hide), not on the Cash book.

### 9.2 The data (migration 86)

- **`OfficeCategory`**, a tenant table (row-level security, a fixture
  row): `builtIn` (the code of a built-in category this row renames or
  hides, or null), `name` (the name shown; null on a built-in nobody
  renamed, whose label then comes from the locale), `hidden`, who
  created it, when, and when it last changed. One row per built-in per
  organization at most (`@@unique([organizationId, builtIn])`); a CHECK
  that a row names a built-in or carries a name.
- **`OfficeExpense.category` becomes `categoryKey`**, text: a built-in
  code (`RENT` … `OTHER`, as before) or the id of an added category —
  the pattern migration 81 used for `OfficeStaff.teamKey` (§6 R10). Every
  stored value is a built-in code, so the copy is the value as text, and
  the enum `OfficeExpenseCategory` is dropped with its column. The
  migration quotes the grep of the column's writers.

### 9.3 Decisions taken to build it

- **H1. The Cash book is five things.** The tabs, the search bar, the
  totals, "Add record" (in the header, beside Export) and the ledger.
  The Date range row and the chip rows are gone from the page.
- **H2. Filters is one button**, closed by default, on its own row under
  the totals — Batches' popover (`Popover`, §6.2.10 part 8). Inside:
  Date From – To (typed or picked), Type (a select; OFFICE is not offered
  Cash in), Employee (a select, every employee, inactive marked), Category
  (a select, every category including hidden ones, so an old expense
  stays findable). Each applied filter shows as a chip beside the button
  with × to clear it; the button is lit while any is applied. The URL
  parameters are unchanged (`from`, `to`, `type`, `staff`, `category`),
  so `cashBookList` — the one filter the page and the CSV call — is
  unchanged and Export still follows the filters.
- **H3. Type is one at a time** (as G11 built it): a select, not chips.
- **H4. No employee control on the Cash book.** The Employee filter and
  the employee select in a record's form remain — choosing who an
  advance is for is entering the record, not managing the employee — and
  the name in the ledger stays a link to the employee. Add, edit and
  Active on/off live on the Employees tab alone; nothing on the Cash book
  creates or changes an employee.
- **H5. Categories in Settings → Dushanbe office**, set by OWNER or ADMIN
  (`organization:update`, as the rate and the teams), shown to whoever
  reads the office. A list of every category in order — the built-ins
  but Other in their order, the added ones by name, Other last — each
  with its name, Rename and Hide / Show; then "Add category". A hidden
  category is not offered when an expense is added, nor when one is
  edited unless it is that expense's own; its expenses keep it, show it
  and are filtered by it. The last shown category cannot be hidden. A
  name already used — another category's name or a built-in's code, case
  aside — is refused by name. Nothing is deleted: a category with
  expenses would leave them nameless.
- **H6. One predicate per behaviour.** A category key is checked by
  `officeCategoryKey` (a built-in code, or an added category of THIS
  organization); a key is named by `categoryName`; the form's choices
  are `categoryChoices`, which every form reads; "may this expense carry
  this category" is `categoryAllowed`, which every expense write asks.
- **H7. The CSV's category column** writes a built-in's CODE, as every
  CSV writes codes (§7.1.5), and an added category's NAME: an added
  category's id never leaves the server.

### 9.4 Acceptance

- [ ] The Cash book renders no chip row and no date-range row; one
      Filters button, closed; the five things of H1 (source and render).
- [ ] Filters applied through the popover narrow the ledger and the CSV
      alike (`cashBookList`, agreement test both sides > 0).
- [ ] No employee add / edit / active control is reachable from the Cash
      book (source walk).
- [ ] Settings: add, rename, hide and show a category; a hidden one is
      refused on a new expense and kept on its own; the last shown cannot
      be hidden; a duplicate name is refused (integration).
- [ ] `OfficeCategory` in the isolation fixture; RLS proved.
- [ ] Guards watched failing; EN and RU for every new word.

### 9.5 Flags

- **An added category's name is one name in both locales.** A built-in
  nobody renamed reads in the viewer's language; once renamed, or added,
  it reads as typed, in EN and RU alike.

## 10. The Expenses tab (owner's brief, 2026-12-21, after `32a61a5`)

_TMS-DESIGN-SYSTEM.md v11.81 carries the screen (§6.12)._

### 10.1 Scope (the owner's words, numbered as given)

1. A third tab, **"Expenses"**: Cash book · Employees · Expenses.
2. The expense categories as a list down the left, each with its total for
   the chosen range (Utilities, Office supplies, Rent, …, All). Clicking one
   shows that category's expenses on the right: date, description, paid to,
   amount, running total; with search, the Date filter and Export CSV.
3. Category management (rename, add, hide, reorder) lives on this tab for
   Owner / Admin, moved here from Settings → Dushanbe office.
4. Add record stays on the Cash book; **"Add expense"** on this tab opens
   the same form with Type preset to Expense and the selected category.
5. The Office role can use the tab, not manage categories.
6. No data model change.

### 10.2 The data

None. The tab reads the expenses and categories migration 86 left.
**Reorder is not built** (the owner's answer, 2026-12-21): an order needs a
column `OfficeCategory` does not have, which point 6 rules out. The order
stays §9 H5's — the built-ins but Other in their order, the added ones by
name, Other last. Flagged in §10.5.

### 10.3 Decisions taken to build it

- **J1. The route.** `/office?tab=expenses`; the selected category is
  `?category=<key>` (a built-in code or an added category's id); none
  selected is **All**. The range is `?from&to`, the search `?q`, as on the
  Cash book.
- **J2. One predicate.** The tab's rows are `cashBookList` with the type
  pinned to Expense (`expenseTabList`); its Export is `/office/export` with
  `type=expense` and the same category, range and search, which runs the
  same `cashBookList`. There is no second expense filter and no new route.
- **J3. The left list** is `categoryEntries` (§9 H6) — every category in
  THE order, hidden ones marked — with **All** first. Each line's total is
  the category's expenses over the range only (TJS, USD under); search
  narrows the table, not the totals, as on the Cash book (§8 G5). All is
  the sum of the lines and equals the Cash book's Spent less advances and
  salary payments over the same range. The selected line is lit.
- **J4. The table**, newest first: Date, Description, Paid to, Amount (as
  entered with its currency, the other currency's figure under it),
  **Running total** (TJS, USD under). The running total adds the shown
  rows oldest to newest, so the top row's figure is the total of what is
  shown — the line's total when there is no search. Category is a column
  only under All. Edit / Delete on the row, as on the Cash book (the same
  form and action).
- **J5. "Add expense"** (header, beside Export) opens the Cash book's
  record form on this tab with Type set to Expense and Category set to the
  selected one (the first shown category under All, or Other). Saving
  returns to this tab and category. "Add record" stays on the Cash book.
- **J6. Managing categories** moves from Settings → Dushanbe office to this
  tab, under the table, for a session holding `organization:update` (OWNER,
  ADMIN): every category with Rename and Hide / Show, then Add category
  (§9 H5's rules unchanged). OFFICE sees the list and the expenses, never a
  managing control — not rendered and not in the payload. Settings keeps
  the rate and the teams.

### 10.4 Acceptance

- [ ] Three tabs; `/office?tab=expenses` renders the list, the table, the
      search bar under the tabs, the Date filter and Export (render sweep).
- [ ] Line totals over five ranges sum to All, and All equals the Cash
      book's Spent less advances and salary payments (both > 0).
- [ ] The top row's running total equals the shown rows' sum; the page
      and the CSV list the same expenses (both > 0).
- [ ] The managing controls render only behind `organization:update`;
      Settings no longer renders them (source walk).
- [ ] Guards watched failing; EN and RU for every new word.

### 10.5 Flags

- **Reorder is not built** (§10.2). It needs one additive column; say the
  word and it is migration 87.
