import {
  officeSummary,
  officeToday,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeRates,
  summaryCsv,
  summaryRange,
} from '@/lib/office'
import { officeCsv } from '../csv-response'

// GET /office/export — Overview's range, both currencies (v11.73: was
// /office/summary/export). Unchanged for every role: the cash is not in it.
export async function GET(request: Request): Promise<Response> {
  return officeCsv(request, 'overview', async (tx, raw) => {
    const expenses = await readOfficeExpenses(tx)
    const employees = await readOfficeEmployees(tx)
    const rates = await readOfficeRates(tx)
    const range = summaryRange(raw, officeToday(new Date()))
    return summaryCsv(officeSummary(expenses, employees, rates, range))
  })
}
