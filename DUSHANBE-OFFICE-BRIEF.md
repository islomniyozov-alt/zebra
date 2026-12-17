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
