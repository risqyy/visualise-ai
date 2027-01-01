import { MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/** Number of unresolved comments on a point; renders nothing for zero. */
export function CommentCount({ count }: { count: number | undefined }) {
  const { t } = useTranslation('proposals')
  if (!count) return null
  return (
    <span
      role="img"
      aria-label={t('comments.openCount', { count })}
      className="bg-primary text-primary-foreground ml-auto inline-flex h-4 shrink-0 items-center gap-0.5 rounded-sm px-1 font-sans text-2xs font-semibold tabular-nums"
    >
      <MessageSquare className="size-2.5" aria-hidden="true" />
      {count}
    </span>
  )
}
