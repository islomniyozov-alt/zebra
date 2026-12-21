import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import {
  readOfficeCategories,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeFunding,
} from '@/lib/office'
import { cashBookCsv, cashBookList, cashBookRows } from '@/lib/office-cash'
import { officeCsv } from '../csv-response'

// GET /office/export — the Cash book's filtered set, every page, both
// currencies (TMS §6.12 v11.77; was Overview's month table). `office:export`.
// Cash in is `office.funding:read` (§8 G3): for OFFICE the funding is never
// read, so its CSV has no Cash-in row and no Cash left columns.
export async function GET(request: Request): Promise<Response> {
  const seesCash = await currentUserCan('read', 'office.funding')
  const funding = seesCash
    ? await withCurrentOrg('read', 'office.funding', (tx) =>
        readOfficeFunding(tx),
      )
    : null
  return officeCsv(request, 'cash-book', async (tx, raw) => {
    const rows = cashBookRows({
      funding,
      expenses: await readOfficeExpenses(tx),
      employees: await readOfficeEmployees(tx),
    })
    return cashBookCsv(
      cashBookList(rows, raw),
      funding !== null,
      await readOfficeCategories(tx),
    )
  })
}
