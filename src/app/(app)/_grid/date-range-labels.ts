import type { MessageKey } from '@/lib/i18n'
import { RANGE_PRESETS, type RangePreset } from '@/lib/date-range'
import type { DateRangeLabels } from './DateRangeFilter'

/** The range control's words, the same on every list that has one (§7.4). */
export function rangeLabels(
  t: (key: MessageKey) => string,
  label: MessageKey,
): DateRangeLabels {
  return {
    label: t(label),
    from: t('loads.filter.range.from'),
    to: t('loads.filter.range.to'),
    clear: t('loads.filter.range.clear'),
    presets: Object.fromEntries(
      RANGE_PRESETS.map((preset) => [preset, t(`filter.range.${preset}`)]),
    ) as Record<RangePreset, string>,
  }
}
