import { expenseList, expensesCsv, readOfficeExpenses } from '@/lib/office'
import { officeCsv } from '../../csv-response'

// GET /office/expenses/export — the Expenses list's filters, every page.
export async function GET(request: Request): Promise<Response> {
  return officeCsv(request, 'expenses', async (tx, raw) =>
    expensesCsv(expenseList(await readOfficeExpenses(tx), raw)),
  )
}
