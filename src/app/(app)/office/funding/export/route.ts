import { fundingCsv, fundingList, readOfficeFunding } from '@/lib/office'
import { officeCsv } from '../../csv-response'

// GET /office/funding/export — the Funding list's filters, every page.
// `office.funding:export`: OWNER and ADMIN; OFFICE is answered 403.
export async function GET(request: Request): Promise<Response> {
  return officeCsv(
    request,
    'funding',
    async (tx, raw) =>
      fundingCsv(fundingList(await readOfficeFunding(tx), raw)),
    'office.funding',
  )
}
