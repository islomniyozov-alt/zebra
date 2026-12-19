import {
  ForbiddenError,
  UnauthenticatedError,
  withCurrentOrg,
} from '@/lib/auth-context'
import type { RawParams } from '@/lib/list-view'
import type { TxClient } from '@/lib/tenancy'

// THE DUSHANBE OFFICE'S CSVs (TMS §6.12, §7.1.5). Every page of the filtered
// set, behind `office:export` — its own routes, so Accounting's `/exports`
// never learns these grids exist (brief D13).

export async function officeCsv(
  request: Request,
  name: string,
  build: (tx: TxClient, raw: RawParams) => Promise<string>,
  // The cash fund's CSV asks `office.funding:export` (v11.73), which OFFICE
  // does not hold; every other office CSV asks `office:export`.
  resource: 'office' | 'office.funding' = 'office',
): Promise<Response> {
  const raw: RawParams = Object.fromEntries(new URL(request.url).searchParams)
  try {
    const body = await withCurrentOrg(
      'export',
      resource,
      (tx) => build(tx, raw),
      { timeoutMs: 60_000 },
    )
    const day = new Date().toISOString().slice(0, 10)
    return new Response(body, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="dushanbe-office-${name}-${day}.csv"`,
        'cache-control': 'no-store',
      },
    })
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return new Response('Sign in first.', { status: 401 })
    }
    if (error instanceof ForbiddenError) {
      return new Response('Your role does not permit this.', { status: 403 })
    }
    throw error
  }
}
