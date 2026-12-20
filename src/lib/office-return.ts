// ---------------------------------------------------------------------------
// WHERE A DUSHANBE OFFICE FORM RETURNS TO (TMS §6.12).
//
// The form posts the list's own URL back as `back`, so a save lands on the
// same filtered list it was opened from. It is a URL from the browser, so it
// is held to the section: `/office` itself (the Cash book, v11.77) or a path
// under /office/ on this origin, or the fallback. Never somewhere else — a form field must not become a redirect to
// another site — and never with the form still open (`add`, `edit`, `pay`).
// ---------------------------------------------------------------------------

const BASE = 'http://office.invalid'

/** `/office` or below it — the section, and nothing that merely starts so. */
const inSection = (path: string): boolean =>
  path === '/office' || path.startsWith('/office/')

export function officeReturnPath(back: unknown, fallback: string): string {
  // A cheap first look; `inSection` on the parsed path is the gate.
  if (typeof back !== 'string' || !back.startsWith('/office')) return fallback
  let url: URL
  try {
    url = new URL(back, BASE)
  } catch {
    return fallback
  }
  if (url.origin !== BASE || !inSection(url.pathname)) {
    return fallback
  }
  url.searchParams.delete('add')
  url.searchParams.delete('edit')
  url.searchParams.delete('pay')
  const query = url.searchParams.toString()
  return query === '' ? url.pathname : `${url.pathname}?${query}`
}
