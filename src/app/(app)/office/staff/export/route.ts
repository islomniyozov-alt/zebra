import { paymentList, paymentsCsv, readOfficePayments } from '@/lib/office'
import { officeCsv } from '../../csv-response'

// GET /office/staff/export — the Staff pay list's filters, every page.
export async function GET(request: Request): Promise<Response> {
  return officeCsv(request, 'staff-pay', async (tx, raw) =>
    paymentsCsv(paymentList(await readOfficePayments(tx), raw)),
  )
}
