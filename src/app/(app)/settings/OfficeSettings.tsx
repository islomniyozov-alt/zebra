import Link from 'next/link'
import { currentUserCan, withCurrentOrg } from '@/lib/auth-context'
import type { MessageKey } from '@/lib/i18n'
import { officeToday, readOfficeRates, readOfficeTeams } from '@/lib/office'
import { formatRate } from '@/lib/office-money'
import { RateForm, TeamForm } from '../office/OfficeForms'
import { formErrors, formWords } from '../office/office-page'

// ---------------------------------------------------------------------------
// SETTINGS → DUSHANBE OFFICE (TMS §6.12; DUSHANBE-OFFICE-BRIEF.md §6 R1,
// R10). The organization's ONE TJS-per-USD rate, with its history newest
// first, and the teams added beside the seven built in. The expense
// categories moved to Dushanbe office → Expenses (v11.81, brief §10 J6); a
// line here points there. Shown to a role that
// reads the office; set only by one holding `organization:update` (OWNER,
// ADMIN) — the actions ask for it again.
// ---------------------------------------------------------------------------

export async function OfficeSettings({
  t,
  locale,
  mayEdit,
}: {
  t: (key: MessageKey) => string
  locale: string
  mayEdit: boolean
}) {
  if (!(await currentUserCan('read', 'office'))) return null
  const { rates, teams } = await withCurrentOrg(
    'read',
    'office',
    async (tx) => ({
      rates: await readOfficeRates(tx),
      teams: await readOfficeTeams(tx),
    }),
  )
  const today = officeToday(new Date())
  const words = formWords(t)
  const errors = formErrors(t)

  return (
    <section
      className="flex flex-col gap-z4 rounded-card border border-border bg-surface p-z4"
      aria-labelledby="office-settings"
    >
      <h2 id="office-settings" className="text-md font-semibold text-ink">
        {t('office.settings.title')}
      </h2>

      <div className="flex flex-col gap-z2">
        <h3 className="text-base font-medium text-ink">
          {t('office.settings.rate')}
        </h3>
        <p className="text-sm text-ink-3">{t('office.settings.rateBody')}</p>
        {mayEdit ? (
          <RateForm
            today={today}
            words={words}
            labels={{
              effectiveFrom: t('office.settings.effectiveFrom'),
              rate: t('office.settings.rateValue'),
            }}
            errors={errors}
          />
        ) : null}
        {rates.length === 0 ? (
          <p className="text-sm text-warning">{t('office.settings.noRates')}</p>
        ) : (
          <table className="w-full max-w-[560px] text-sm">
            <thead>
              <tr className="text-start text-xs uppercase text-ink-2">
                <th className="py-z1 text-start">
                  {t('office.settings.effectiveFrom')}
                </th>
                <th className="py-z1 text-end">
                  {t('office.settings.rateValue')}
                </th>
                <th className="py-z1 ps-z3 text-start">
                  {t('office.settings.setBy')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rates.map((rate) => (
                <tr key={rate.id} className="border-t border-border">
                  <td className="py-z1 font-mono" dir="ltr">
                    {rate.effectiveFrom}
                  </td>
                  <td className="py-z1 text-end font-mono tabular-nums">
                    {formatRate(rate.rateTjsPerUsd4, locale)}
                  </td>
                  <td className="py-z1 ps-z3">{rate.setByName ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="flex flex-col gap-z2">
        <h3 className="text-base font-medium text-ink">
          {t('office.settings.teams')}
        </h3>
        <p className="text-sm text-ink-3">
          {t('office.settings.teamsBody')}{' '}
          {teams.length === 0
            ? t('office.settings.noTeams')
            : teams.map((team) => team.name).join(', ')}
        </p>
        {mayEdit ? (
          <TeamForm
            labels={{
              name: t('office.settings.teamName'),
              add: t('office.settings.addTeam'),
            }}
            errors={errors}
          />
        ) : null}
      </div>

      <p className="text-sm text-ink-3" data-office-categories-moved>
        <Link
          href="/office?tab=expenses"
          className="text-accent hover:underline"
        >
          {t('office.settings.categoriesMoved')}
        </Link>
      </p>
    </section>
  )
}
