import { Check, Clock, RotateCcw, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { ReviewStatus } from '@/api/types'
import { Badge } from '@/components/ui/badge'

const ICONS = { pending: Clock, changes_requested: RotateCcw, accepted: Check, rejected: X } as const

export function ReviewStatusBadge({ status }: { status: ReviewStatus }) {
  const { t } = useTranslation('proposals')
  const Icon = ICONS[status]
  return (
    <Badge variant={status === 'pending' ? 'default' : 'outline'} className="rounded-sm" data-testid="review-status" data-status={status}>
      <Icon aria-hidden="true" />
      {t(`reviewStatus.${status}`)}
    </Badge>
  )
}
