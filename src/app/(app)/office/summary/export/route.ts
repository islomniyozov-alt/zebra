import {
  officeSummary,
  officeToday,
  readOfficeExpenses,
  readOfficePayments,
  summaryCsv,
  summaryRange,
} from '@/lib/office'
import { officeCsv } from '../../csv-response'

// GET /office/summary/export — the Summary's range, both currencies.
export async function GET(request: Request): Promise<Response> {
  return officeCsv(request, 'summary', async (tx, raw) => {
    const expenses = await readOfficeExpenses(tx)
    const payments = await readOfficePayments(tx)
    const range = summaryRange(raw, officeToday(new Date()))
    return summaryCsv(officeSummary(expenses, payments, range))
  })
}
