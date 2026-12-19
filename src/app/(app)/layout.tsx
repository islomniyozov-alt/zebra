import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { getShellContext } from '@/lib/auth-context'
import { getLocaleContext } from '@/lib/locale'
import { navigationFor } from '@/lib/permissions'
import type { Density } from '@/lib/preferences'
import { Sidebar, type SidebarGroup } from '@/components/shell/Sidebar'
import { Topbar } from '@/components/shell/Topbar'
import { ribbonBranch } from '@/lib/environment'
import type { MessageKey } from '@/lib/i18n'
import {
  pageTimingLine,
  shellIsolateMark,
  shellTimingLine,
  stopwatch,
  timed,
  writeTimingLater,
  writeTimingLine,
} from '@/lib/request-timing'
import { requestClient, statementsOf } from '@/lib/db'

// §6.1 — the app shell. Sidebar 224px, topbar 48px, content the only scrolling
// region.
//
// Design-system rule 10, as clarified 2026-11-06: NO INNER SCROLL CONTAINER
// except designated table bodies — and the CONTENT COLUMN IS THE SCROLLING
// REGION, not a second one. The shell is h-screen with overflow-hidden; the
// column under the topbar is min-h-0 flex-1 AND overflow-y-auto. A page that
// owns a table body gives it min-h-0 flex-1 and the body scrolls under its
// sticky header while the column never overflows; a page with no table body
// (a detail form, the draft batch's fifty trips) grows past the column and the
// column scrolls. Until this the column was a bounded box that did not scroll,
// so every page had to carry `min-h-0 flex-1 overflow-y-auto` itself, and the
// one that did not (2026-11-02, `e104482`) was clipped at 100% zoom with no
// scrollbar. tests/batch-page-scroll.test.ts pins the column.

export default async function AppLayout({ children }: { children: ReactNode }) {
  // GAPS 26, MEASUREMENT ONLY: the three reads every page pays before its
  // own, timed, and written as one structured line for the tail
  // (`request-timing.ts`). Numbers and a role — nothing else.
  const clock = stopwatch()
  const isolate = shellIsolateMark(clock.startedAt)
  // THE ONE READ (GAPS 42 item 3; §6.10 v10.93; migration 71): the session,
  // the viewer's own name and email, and the density preference in one
  // statement — where three reads in sequence used to stand, 840 ms median
  // of this line on every page. `getSession()` elsewhere in the request is
  // derived from this same cached read.
  const { value: shell, ms: sessionMs } = await timed(() => getShellContext())
  if (!shell) redirect('/login')
  const session = shell.session

  const { t } = await getLocaleContext()

  // §6.1.2 — WHICH DATABASE THIS WORKER READS, from the binding, on the server.
  // `null` on production, and the Topbar renders nothing at all for that.
  const dataFrom = ribbonBranch(process.env)

  // Filtered by permission before it reaches the component. A dispatcher
  // without financial permission is not handed a Money group to hide — the
  // group is absent from the payload (§7).
  // Translated here, on the server, because a translator is a closure and a
  // closure cannot be serialised across to a client component.
  const groups: SidebarGroup[] = navigationFor(session).map((group) => ({
    key: group.key,
    label: group.labelKey ? t(group.labelKey as MessageKey) : null,
    ...(group.href ? { href: group.href } : {}),
    items: group.items.map((item) => ({
      key: item.key,
      label: t(item.labelKey as MessageKey),
      href: item.href,
    })),
  }))

  // §6.3 — the authorities this user may see, by name. An empty scope list
  // means every authority in the organization, so the query answers both cases
  // without the layout knowing which it is in.
  //
  // The chip colour is positional and therefore stable for a given
  // organization: the colour a dispatcher learns does not move between
  // sessions.
  //
  // The density preference rides along in the same transaction. It is one
  // more row read on a connection that is already open, and putting it in its
  // own `withCurrentOrg` would cost a second round trip to us-east-2 on every
  // single page — see the arithmetic on LOAD_WRITE_TIMEOUT_MS.
  // THE AUTHORITY LIST WENT WITH THE TOPBAR FILTER (2026-09-06). Every page in
  // the shell used to load every active company the viewer could see, purely to
  // draw buttons at the top. The loads list fetches its own now, on the one
  // screen that offers the narrowing.
  //
  // THE RESOURCE STAYS `company` DELIBERATELY, even though this reads only a
  // density preference now. Every role that can load the shell already holds
  // `company:read` — that is what makes the app render today — so leaving it
  // changes nothing, while narrowing it is a permission change dressed as a
  // cleanup, and the wrong guess locks somebody out of every screen at once.
  // Worth revisiting against the role matrix, deliberately, not in passing.
  //
  // REVISITED AGAINST THE ROLE MATRIX ON 2026-10-10, as the line above asked.
  // The six-role sweep (§6.8) found the guess it warned about: a DRIVER holds
  // no `company:read`, so this read threw on EVERY page and a driver met a
  // server error everywhere, their own account included. Neither value is
  // the organization's — both are the person's own:
  //
  //   * the NAME comes through the own-account handle, as `/account` reads it
  //     (`User` is outside row-level security; src/lib/auth-db.ts);
  //   * the DENSITY is read in the tenant transaction for every role that
  //     holds `company:read`, exactly as before, and is the default for a role
  //     that does not — a driver has no grid to be dense on.
  //
  // So nothing about the shell's permission changes for the five roles that
  // load it today, and the sixth gets a shell instead of a 500.
  //
  // AND SINCE 2026-11-12 (v10.93) BOTH COME FROM THE ONE READ ABOVE: the
  // name and email beside the session's own columns, the density through the
  // function's one predicate — the session's own user in the session's own
  // organization — for every role, the driver's included; it is the person's
  // own row, and a role with no grid does not use it. The `company:read`
  // question that stood in front of the density read was a permission on a
  // preference, and it is gone with the read.
  const account = shell.account
  const density: Density = shell.density

  // From `after()`, into this invocation's log — inline renders included
  // (§6.10: a sign-in renders this inside its own POST response).
  writeTimingLine(
    shellTimingLine({
      role: session.role,
      spans: {
        sessionMs,
        // The two reads the one read replaced did not run: null, not 0, so
        // the sweep reads an absence and not a free read.
        accountMs: null,
        densityMs: null,
        totalMs: clock.ms(),
      },
      isolate,
      startedAt: clock.startedAt,
    }),
  )
  // THE PAGE'S LINE (GAPS 42): built when `after()` runs it, once the
  // response has gone out — so the count is the request's whole count, the
  // page's reads included, and the wall is this clock read then. The handle
  // is the request's one client (GAPS 32), the one every read goes through.
  const client = requestClient()
  writeTimingLater(() =>
    pageTimingLine({
      role: session.role,
      statements: statementsOf(client),
      totalMs: clock.ms(),
      startedAt: clock.startedAt,
    }),
  )

  return (
    /* §5.1 lives HERE rather than on <html>: the preference belongs to a
     * signed-in user and the root layout has no session — the login screen has
     * no density to have. `--z-row-height` is a custom property, so it cascades
     * from this element to everything the shell contains.
     *
     * `relative` MAKES THE SHELL EVERY STRAY ABSOLUTE ELEMENT'S BOX (owner's
     * report 2026-11-16). An `sr-only` element is `position: absolute`; with
     * no positioned ancestor it sat at its place deep in a scrolled page while
     * being laid out against the DOCUMENT, so the document grew to reach it
     * (1,860 px on /dashboard at 961) and scrolling it lifted the shell out of
     * the window. Positioned and `overflow-hidden`, the shell contains and
     * clips them, and the document stays one window tall. */
    <div
      data-density={density}
      className="relative flex h-screen overflow-hidden bg-surface-2"
    >
      <Sidebar
        groups={groups}
        appName={t('app.name')}
        navLabel={t('nav.group.operations')}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          // NAME FIRST, EMAIL AS THE FALLBACK, and never initials. Daler on the
          // "OW" badge it replaced: "everybody will call it account or admin
          // account or dispatch account; OW means nothing to anyone." A name
          // says the one thing the control needs to say — this is mine.
          accountName={account.name.trim() || account.email}
          // §6.1.2. `null` on production, and the Topbar renders nothing for it.
          dataFrom={dataFrom}
          labels={{
            notifications: t('topbar.notifications'),
            userMenu: t('topbar.userMenu'),
            dataFrom: t('topbar.dataFrom').replace('{branch}', dataFrom ?? ''),
          }}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {children}
        </div>
      </div>
    </div>
  )
}
