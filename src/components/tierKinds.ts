import type { TFunction } from 'i18next'
import type { TierKind } from '../domain/types'

// Who a priority tier matches, in words (the engine's tierMatches()).
export function tierKindLabel(t: TFunction, kind: TierKind): string {
  switch (kind) {
    case 'sibling':
      return t('tierKind.sibling', 'Matches: sibling enrolled')
    case 'indigenous':
      return t('tierKind.indigenous', 'Matches: Indigenous community member')
    case 'staff_child':
      return t('tierKind.staff', 'Matches: child of staff')
    case 'neighbourhood':
      return t('tierKind.neighbourhood', 'Matches: neighbourhood resident')
    case 'general':
      return t('tierKind.general', 'Matches: everyone (catch-all)')
  }
}

// The same, without "Matches:", for a menu already labelled "Who it matches".
export function tierKindShort(t: TFunction, kind: TierKind): string {
  switch (kind) {
    case 'sibling':
      return t('tierKindShort.sibling', 'Sibling enrolled')
    case 'indigenous':
      return t('tierKindShort.indigenous', 'Indigenous community member')
    case 'staff_child':
      return t('tierKindShort.staff', 'Child of staff')
    case 'neighbourhood':
      return t('tierKindShort.neighbourhood', 'Neighbourhood resident')
    case 'general':
      return t('tierKindShort.general', 'Everyone (catch-all)')
  }
}
