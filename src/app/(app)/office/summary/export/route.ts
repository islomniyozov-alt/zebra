import {
  officeSummary,
  officeToday,
  readOfficeEmployees,
  readOfficeExpenses,
  readOfficeRates,
  summaryCsv,
  summaryRange,
} from '@/lib/office'
import { officeCsv } from '../../csv-response'

// GET /office/summary/export — the Summary's range, both currencies.
export async function GET(request: Request): Promise<Response> {
  return officeCsv(request, 'summary', async (tx, raw) => {
    const expenses = await readOfficeExpenses(tx)
    const employees = await readOfficeEmployees(tx)
    const rates = await readOfficeRates(tx)
    const range = summaryRange(raw, officeToday(new Date()))
    return summaryCsv(officeSummary(expenses, employees, rates, range))
  })
}
