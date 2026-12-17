import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import type { OfficeFormError } from '@/lib/office'
import type { FormWords } from './OfficeForms'

// The Dushanbe office pages' shared words and URL helpers (TMS §6.12).

type T = (key: MessageKey) => string

export function formWords(t: T): FormWords {
  return {
    save: t('office.save'),
    cancel: t('office.cancel'),
    date: t('office.field.date'),
    dateHint: t('office.field.dateHint'),
    tjs: t('office.field.tjs'),
    rate: t('office.field.rate'),
    rateHint: t('office.field.rateHint'),
    usd: t('office.field.usd'),
  }
}

const ERRORS: readonly OfficeFormError[] = [
  'amountRequired',
  'amountInvalid',
  'amountNotPositive',
  'rateRequired',
  'rateInvalid',
  'rateNotPositive',
  'dateRequired',
  'dateInvalid',
  'categoryInvalid',
  'descriptionRequired',
  'staffRequired',
  'staffInactive',
  'nameRequired',
  'teamInvalid',
  'notFound',
]

/** Every refusal the forms can return, in words. */
export function formErrors(t: T): Record<string, string> {
  return Object.fromEntries(
    ERRORS.map((code) => [code, t(`office.error.${code}` as MessageKey)]),
  )
}

/** The request's query as URLSearchParams, first value of each key. */
export function searchOf(raw: RawParams): URLSearchParams {
  return new URLSearchParams(
    Object.entries(raw).flatMap(([key, value]) =>
      value === undefined
        ? []
        : [[key, Array.isArray(value) ? (value[0] ?? '') : value]],
    ),
  )
}

/** This list's URL with some keys set or removed. */
export function hrefWith(
  path: string,
  search: URLSearchParams,
  changes: Record<string, string | null>,
): string {
  const next = new URLSearchParams(search)
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) next.delete(key)
    else next.set(key, value)
  }
  const query = next.toString()
  return query === '' ? path : `${path}?${query}`
}

const one = (value: RawParams[string]): string | null =>
  typeof value === 'string' && value !== '' ? value : null

export const param = one
