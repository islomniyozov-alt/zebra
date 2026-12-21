import type { MessageKey } from '@/lib/i18n'
import type { RawParams } from '@/lib/list-view'
import { CASH_KINDS, type CashKind, type OfficeFormError } from '@/lib/office'
import type { FormWords, RecordLabels } from './OfficeForms'

// The Dushanbe office pages' shared words and URL helpers (TMS §6.12).

type T = (key: MessageKey) => string

export function formWords(t: T): FormWords {
  return {
    save: t('office.save'),
    cancel: t('office.cancel'),
    date: t('office.field.date'),
    dateHint: t('office.field.dateHint'),
    amount: t('office.field.amount'),
    currency: t('office.field.currency'),
    rateOn: t('office.field.rateOn'),
    noRate: t('office.error.noRate'),
    tjs: t('office.col.tjs'),
    usd: t('office.col.usd'),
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
  'categoryHidden',
  'categoryExists',
  'lastCategory',
  'descriptionRequired',
  'currencyInvalid',
  'noRate',
  'staffRequired',
  'staffInactive',
  'monthInvalid',
  'nameRequired',
  'teamInvalid',
  'teamExists',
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

/** A team code in words. */
export function teamLabel(t: T): (code: string) => string {
  return (code) => t(`office.team.${code}` as MessageKey)
}

const one = (value: RawParams[string]): string | null =>
  typeof value === 'string' && value !== '' ? value : null

export const param = one

const KIND_LABEL: Record<CashKind, MessageKey> = {
  in: 'office.kind.in',
  expense: 'office.kind.expense',
  advance: 'office.kind.advance',
  salary: 'office.kind.payment',
}

/** Each record type in words: the Cash book's and the Expenses tab's. */
export function kindLabelsOf(t: T): Record<CashKind, string> {
  return Object.fromEntries(
    CASH_KINDS.map((kind) => [kind, t(KIND_LABEL[kind])]),
  ) as Record<CashKind, string>
}

/** The record form's labels — one form on both tabs (§10 J5). */
export function recordLabelsOf(t: T): RecordLabels {
  return {
    type: t('office.cashBook.type'),
    kinds: kindLabelsOf(t),
    category: t('office.field.category'),
    description: t('office.field.description'),
    paidTo: t('office.field.paidTo'),
    broughtBy: t('office.field.broughtBy'),
    note: t('office.field.note'),
    person: t('office.field.person'),
    month: t('office.field.forMonth'),
    monthHint: t('office.field.monthHint'),
  }
}
