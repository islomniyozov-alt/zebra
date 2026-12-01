# Datatruck payroll history import — brief (step 0)

_Owner's brief, 2026-12-01. Written by the second session on `work/second`.
Nothing below is built: this is the profile, the mapping and the rulings
needed before step 1._

**The artefacts** are in `corpus/datatruck/` (gitignored). The files
carry Datatruck's export names, not the names in the request:

| asked for              | on disk                                       | what it is                        |
| ---------------------- | --------------------------------------------- | --------------------------------- |
| `batches-all.xlsx`     | `payroll_batches_2026_12_01_13_25_29.xlsx`    | Payroll → Batches, 269 rows       |
| `statements-all.xlsx`  | `driver-settlements_2026_12_01_13_28_30.xlsx` | Driver settlements, 3,101 rows    |
| `statement-sample.pdf` | `ST-006076.pdf`                               | one statement, SB-000476, 5 trips |

Every number below was measured with `src/lib/datatruck/xlsx.ts` (the reader
the load and driver seeders use) and `parseMoneyToCents`. No database was
read.

**The finding that frames the rest:** the exports carry neither identifier the
request names. The statements export has **no Datatruck driver ID**, only
`Payee`, which is a name. It also has **no load numbers**, only `Trips`, which
is a count. The PDF names loads by Relay load or trip ID (`116JNMV4B`,
`T-115JTV95Z`), not by `DT-` number, and the loads-and-trips export has no
statement or batch column. So drivers can be matched only through their names
(§4). Loads cannot be matched from these files at all (§5).

---

## 1. Profile

**Batches export.** Columns: `Batch ID`, `Post status`, `Created by`,
`Created date`, `Check date`, `Period`, `Settlements`, `Amount`,
`Pay company`, `Notes`.

- 269 batches, all with distinct IDs, from SB-000034 to SB-000476. The 174
  numbers missing from that range were deleted in Datatruck, or belong to
  nothing exported.
- Post status: 264 `posted`, 3 `unposted`, 2 `partial_posted`.
- Pay company: Dolphin Transport inc 139, RAM Haulage LLC 55, American Soldier
  Transport LLC 44, Midwest Global Logistics LLC 31.
- Created by: Uktam Badalov 266, Davlatjon Qodirzod 3.
- Notes: 5 are non-empty.
- Periods: 112 distinct, from **Dec 29, 2024 – Jan 04, 2025** to
  **Nov 15 – Nov 21, 2026**. Most are Sunday–Saturday weeks. A handful are
  single days or short ranges, for example `Aug 24, 2025 – Aug 24, 2025` and
  `May 31 – Jun 05, 2025`.

**Statements export.** Columns: `Payee`, `Batch number`, `Settlement date`,
`Period`, `Settlement number`, `MC Number`, `Status`, `Trips`, `Total pay`,
`Total gross`, `Earnings`, `Deductions`, `Other pays`, `Reimbursements`,
`Advances`, `Net Pay`, `Trucks`.

- 3,101 statements, all with distinct numbers, from ST-001079 to ST-006080.
  Settlement dates run from Jan 20, 2025 to Nov 25, 2026.
- Status: 3,082 `posted`, 19 `unposted`. **No row says `paid`.**
- By authority (`MC Number` carries the authority's name, not its MC number):

  | authority                      | statements | net        |
  | ------------------------------ | ---------- | ---------- |
  | Dolphin Transport inc          | 1,757      | $6,343,484 |
  | RAM Haulage LLC                | 867        | $3,518,864 |
  | Midwest Global Logistics LLC   | 280        | $820,464   |
  | American Soldier Transport LLC | 197        | $359,605   |

- 174 distinct payees. 56 statements have zero trips and 59 have a negative
  net.
- Every statement's batch is in the batches export. Every statement's
  `Period`, `Settlement date` and authority equal its batch's `Period`,
  `Created date` and `Pay company`.
- `Trucks`: one unit on 2,886 statements, empty on 191, several units on 24.
- Four payees have two statements in one week, in two different batches of
  the same authority: SB-000382/378, SB-000178/171, SB-000164/163 and
  SB-000093/084.

**The PDF** is the statement header, which is the export's row, plus three
things the export lacks:

- the payment tariff ("32% from gross");
- YTD figures;
- the trip table (load ID, PU/DEL city and date, load gross, miles, amount) and
  the deduction lines.

## 2. Reconciliation — the export agrees with itself, to the cent

- **Net Pay = Earnings − Deductions + Other pays + Reimbursements**, on all
  3,101 rows. Advances is 0 on every row; reimbursements are non-zero on 2.
- **Earnings = the tariff × Total gross**, not Total pay. ST-005708 shows it:
  90% of $5,315.15 is $4,783.64, while Total pay is $5,490.15. Total pay and
  Total gross differ on 47 rows, and the difference is not Other pays on any
  of them.
- **Batch Amount = the sum of its statements' Net Pay**, on all 267 batches
  that have statements. The total is **$11,042,418.11** on both sides.
- **SB-000034 and SB-000035 have no statements in the export.** Both are for
  Dec 29, 2024 – Jan 04, 2025: SB-000034 is Midwest Global Logistics and
  SB-000035 is Dolphin Transport. They hold
  $150,959.61 across 43 statements, according to their `Settlements` column.
- **841 money cells carry binary-float tails**, such as `8779.549999999999`
  and `-551.5700000000001`, with 12–14 decimals. Batch Amount has them too,
  on 19 rows. `parseMoneyToCents` truncates past two places, which loses 44
  cents across the file and breaks the reconciliation. Rounded to the nearest
  cent, everything above holds exactly. The importer therefore needs its own
  parser: round a tail that is within 10⁻⁶ of a whole cent, and refuse any
  other third decimal by row and column. Truncation is ruled out because it
  silently invents a mismatch.

## 3. Mapping to Zebra

**`SettlementBatch`**, one per exported batch:

| Zebra             | from                             |
| ----------------- | -------------------------------- |
| `batchNumber`     | `Batch ID`, verbatim (R6)        |
| `companyId`       | `Pay company`, by name (§3 note) |
| `periodStart/End` | `Period`, parsed as text         |
| `statementDate`   | `Created date`                   |
| `checkDate`       | `Check date`                     |
| `status`          | derived from its statements (R1) |
| `finalizedAt`     | `Created date`                   |
| `notes`           | `Notes`                          |
| imported marker   | new column (§6)                  |

`Created by` has no column to land in, because `finalizedByUserId` is a Zebra
user. It goes into `notes` as "Created in Datatruck by …", or is dropped (R7).

**`Settlement`**, one per exported statement:

| Zebra                 | from                                           |
| --------------------- | ---------------------------------------------- |
| `settlementNumber`    | `Settlement number`, verbatim (R6)             |
| `batchId`             | the batch above                                |
| `companyId`           | `MC Number`, by name                           |
| `driverId`            | `Payee` → driver (§4)                          |
| `periodStart/End`     | `Period`                                       |
| `status`              | `posted` → APPROVED ("Posted"), R1             |
| `grossCents`          | `Total gross` — the base the tariff applies to |
| `earningsCents`       | `Earnings`                                     |
| `deductionsCents`     | `Deductions`                                   |
| `otherPayCents`       | `Other pays`                                   |
| `reimbursementsCents` | `Reimbursements`                               |
| `advancesCents`       | `Advances`                                     |
| `netCents`            | `Net Pay`                                      |
| `unitNumber`          | `Trucks`, verbatim (it can name several units) |
| `approvedAt`          | `Settlement date`                              |
| new columns (§6)      | imported marker, `Total pay`, `Trips` count    |

**Every figure is stored as exported and never recomputed.** The importer
writes no `SettlementLine`, `SettlementLoadLine` or `SettlementDeductionLine`
rows, and calls no engine function. A Zebra statement's figures are normally
the sum of its lines; an imported one has no lines, and its header is the
record.

The authority names have to resolve to `Company` rows on production. The
names on the September seeds are the same four. The preview prints each
mapping and refuses on a name it cannot place.

## 4. Drivers — by name, through the Datatruck ID where one exists

The statements export carries no driver ID, so matching goes in two steps:

1. Compute the payee's `nameKey` (`src/lib/name-key.ts`, the key the load and
   trips importers share). Look it up among the Datatruck driver exports to get
   the payee's **Driver ID**, then find the production driver whose
   `Driver.externalId` equals that ID.
2. If the payee is in no export, look the `nameKey` up against production's
   `Driver` first and last names directly. These are drivers hired after the
   September exports and entered in Zebra by hand.

If two drivers share a key, that payee is refused by name and never guessed.

**Measured against the seed source**, meaning the three September driver
exports (170 keys); production was not read:

- 161 of 174 payees map to exactly one Datatruck Driver ID.
- 0 map to more than one.
- **13 payees are in no export**, with 69 statements between them.

These are the 13 that cannot be matched by name against the exports. Most
are recent hires, and step 2 may find them on production:

| payee                   | statements | last week         |
| ----------------------- | ---------- | ----------------- |
| AYUB RAHIMZODA          | 11         | Nov 15 – 21, 2026 |
| SUKHROB MASAKOV         | 8          | Nov 15 – 21, 2026 |
| AKMALJON SHATAKOV       | 8          | Nov 15 – 21, 2026 |
| HOSSEIN DOSHMANZIARI    | 8          | Nov 01 – 07, 2026 |
| DIANA GRANADOS ALVARADO | 7          | Nov 15 – 21, 2026 |
| JULIA ROSE HALL         | 6          | Nov 15 – 21, 2026 |
| SULTONZODI YUSUF        | 6          | Nov 15 – 21, 2026 |
| JONATHAN RODRIGUEZ      | 4          | Nov 15 – 21, 2026 |
| ALISHER MIRZOEV         | 4          | Nov 15 – 21, 2026 |
| MASRUR SULAIMONBEKOV    | 4          | Nov 15 – 21, 2026 |
| ALI VOSSOUGHI           | 1          | Oct 04 – 10, 2026 |
| NILUFAR YOROVA          | 1          | Sep 20 – 26, 2026 |
| Marlon Krishtian        | 1          | Sep 20 – 26, 2026 |

The production preview prints its own version of this list, which is the one
that counts (R4).

## 5. Loads — not matchable from these exports

- No export links a load to a statement. The statements xlsx has a trip count.
- The batches xlsx has nothing at the load level.
- The loads-and-trips export (39 columns, 14,451 rows) has no statement or
  batch column.
- Only the per-statement PDF lists the trips, by Relay load or trip ID. Those
  IDs could match `Load.referenceNumber` or the trip ID, but that would need
  all 3,101 PDFs. 26 are on disk: this one, and 25 older ones in
  `statements-2026-09-19/`.

**So the import links no loads.** That is safe only because of the cutover
(§6). An imported statement does not mark any load as settled, so to Zebra
every load since 2024 is still "on no statement". The carry-over floor is the
only thing that stops those loads walking into the first live batch. If load
linkage is wanted later, it needs a Datatruck export of settlement trips, or
the PDFs read in bulk. That is a separate step and is not in this one.

## 6. History rules, and what enforces each

**The marker.** Migration 78 is additive and nullable. It adds
`importedFrom ImportSource?`, with an enum holding the single value
`DATATRUCK`, to `SettlementBatch` and `Settlement`. It also adds two columns
to `Settlement`, both NULL on every Zebra-made row:

- `importedTotalPayCents Int?`, for `Total pay`, because Zebra has no column
  meaning "gross plus extras";
- `importedTripCount Int?`, for `Trips`, because a Zebra statement counts its
  load lines and an imported one has none.

The new columns need no RLS policy of their own, since the tables already
have one, and no fixture row (AGENTS.md: a new table needs one, a new column
does not).

The screens show "Imported from Datatruck" by name on the batch, the
statement and the driver's Accounting tab. The label comes from `importedFrom`,
never from the number's shape.

**Excluded from the carry-over, at two places:**

- `Organization.payrollCutoverDate` is set to **the day after the last
  imported week**. With Nov 15 – 21, 2026 as the last week, that is
  2026-11-22. The preview prints the from and to values, and the write goes
  through `setPayrollCutover`'s single update, so the audit row records it.
- `carryOverFloorSql`'s fallback, "the earliest live batch", gains
  `AND x."importedFrom" IS NULL`. Without that, clearing the setting on
  Settings would set the floor to Dec 29, 2024, and every unlinked trip since
  then would carry over. A test pins it: an imported batch in 2024 must not
  move the floor.

**Excluded from any recalculation.** There is one guard,
`assertNotImported(row)` in `src/lib/`. Every settlement and batch writer in
`settlements.ts`, `settlement-batch.ts`, `batch-status.ts` and
`settlement-number.ts` calls it first, so refresh, recompute, approve, post,
void, delete, add or remove a load, edit a charge and renumber are all
covered. A refusal is a sentence: "Imported from Datatruck — history, not
editable." A structure test lists every `settlement(Batch)?.update|delete`
site and fails by name on any that skips the guard. The engine's readers that
draft a batch (`batchInputForOrg`) also filter `importedFrom IS NULL`.

**Numbering.** Imported numbers are kept verbatim. After the write, both
`SeriesCounter` rows are raised to at least the highest imported number, so
the next live batch is SB-000477 and the next statement ST-006081: Zebra
continues Datatruck's series. The preview refuses if any number it would
import already exists in Zebra (R6).

## 7. The script — `scripts/import-datatruck-payroll.ts`

- **The default is dev and a preview.** `--production` targets production
  through the allowlisted URL path; the script is added to
  `tests/prod-url-guard.test.ts` in the same commit. `--write` acts. With
  `--production --write` the script requires `--org
cmsbsc82y0000nsvsa6yffuyh`, and prints the organization's id and name
  before anything else, because dev's organization has the same name and slug.
- **The preview prints, by name:**
  - the organization;
  - each authority → `Company`;
  - batches and statements to create, and those already present (with
    identical figures);
  - payees matched, with the step that matched each;
  - payees unmatched, refused and skipped;
  - `SeriesCounter` before and after;
  - the cutover's from and to values;
  - any live Zebra batch whose authority and period overlap an imported one;
  - the reconciliation: the sum of `netCents` to be written against the sum
    of batch Amounts, which must be equal or the run refuses.
- **The write is idempotent and refuses on any difference.** A row keyed by
  `(organizationId, batchNumber)` or `settlementNumber` that is already there
  with the same figures is skipped. One that is there with different figures
  is refused by number. Each batch is written in one transaction with its
  statements, and the run makes no third-party calls.
- **Dates are parsed as text**, in Datatruck's `Mon DD, YYYY` with the
  literal month table the load profiler uses, never through `new Date(text)`.
  A bare date is stored as midnight.

## 8. Rulings needed before step 1

- **R1 — status.** No exported row says `paid`, so "as in Datatruck" means
  Posted. **Recommended:** `posted` maps to `Settlement.APPROVED` and the
  batch derives to FINAL; both read as "Posted" (DRIVER-PAY-BRIEF §5). Nothing
  is marked Paid. The alternative is PAID with `paidAt` set to the check
  date, which asserts something the export does not say.
- **R2 — the 19 unposted statements.**
  - 14 are in SB-000475 and SB-000476, the Nov 15 – 21 week (`partial_posted`).
  - 5 are in SB-000266, SB-000177 and SB-000152, three 2025 batches that were
    never posted.
  - **Recommended:** re-export once Uktam has posted SB-000475/476, and
    import that file. Import the 2025 five as Unposted, marked as imported
    and guarded like everything else, because Datatruck never posted them.
- **R3 — the cutover.** 2026-11-22 holds only if no later week is still
  being paid in Datatruck. If Nov 22 – 28 is run in Datatruck, export again
  after it; the preview computes the date from the file.
- **R4 — unmatched payees.** **Recommended:** `--write` refuses while any
  payee is unmatched. A corpus alias file (payee → Zebra driver id, never
  committed) resolves the ones the production preview still cannot place. The
  alternative is to import the matched rows and skip the rest by name, which
  leaves batch totals short of their exported Amount.
- **R5 — SB-000034 and SB-000035,** which have no statements in the export
  ($150,959.61, week Dec 29, 2024 – Jan 04, 2025). **Recommended:** skip both
  by name, because a batch with no statements has nothing to show. The
  alternative is a re-export.
- **R6 — numbers.** Keep Datatruck's numbers and continue the series at
  SB-000477 and ST-006081 (recommended), or prefix the imported ones.
- **R7 — reports.** Do the accounting reports and the driver's YTD include
  imported history? **Recommended:** yes, labelled. Exclude it from "this
  week" and the dashboard KPIs, which are about live work. Separately, decide
  whether `Created by` goes into `notes` or is dropped.

## 9. Steps after the rulings (proposed, not started)

1. Amend TMS §6.2.10 (v11.61, or the next free version) with the imported
   marker, its label, and the rule that imported rows are not editable.
2. Migration 78 (§6) and `assertNotImported`, with the guard's structure test
   and the carry-over floor exclusion. Breaks are watched failing on: a writer
   without the guard, the floor reading an imported batch, and the counter not
   raised.
3. `src/lib/datatruck/payroll.ts` holds the pure plan (parse, reconcile,
   match) with unit tests against a fixture built from the real export's
   columns. `scripts/import-datatruck-payroll.ts` is the preview and write
   shell.
4. A dev run: preview, write, then preview again to show nothing is created.
   Then Uktam looks at the imported history on dev.
5. Production: Islom applies migration 78, runs the preview, then `--write`
   on his word. The deploy follows the migration (AGENTS.md order).

## 10. Not built, by name

- Load linkage of imported statements (§5).
- Trip and deduction lines and YTD figures from the PDFs.
- The two empty batches (R5).
- Any recomputation, comparison or "did Datatruck pay right" check, because
  the import's whole contract is that it does not compute.
