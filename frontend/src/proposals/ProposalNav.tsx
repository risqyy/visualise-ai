import { FileText, Network, Route, Shapes, type LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { ClassDiagram, FeedbackThread, ProposalSummary } from '@/api/types'
import { PaneHeader } from '@/components/workspace/PaneHeader'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ReportedText } from '@/i18n'
import { cn } from '@/lib/utils'

import { CommentCount } from './CommentCount'
import { ReviewStatusBadge } from './ReviewStatusBadge'
import { sameSection, sectionOfAnchor, type Section } from './sections'

export interface ProposalNavProps {
  items: readonly ProposalSummary[]
  selectedId: string | undefined
  section: Section
  diagrams: readonly ClassDiagram[]
  threads: readonly FeedbackThread[]
  hasMore: boolean
  isLoadingMore: boolean
  onLoadMore: () => void
  onSelect: (proposalId: string, section: Section) => void
}

/** Left pane: the project's proposals and the parts of the selected one. */
export function ProposalNav({
  items,
  selectedId,
  section,
  diagrams,
  threads,
  hasMore,
  isLoadingMore,
  onLoadMore,
  onSelect,
}: ProposalNavProps) {
  const { t } = useTranslation('proposals')
  const openIn = (one: Section) =>
    threads.filter((thread) => thread.status !== 'resolved' && sameSection(sectionOfAnchor(thread.anchor), one)).length

  return (
    <nav className="pane-surface" aria-label={t('nav.label')}>
      <PaneHeader title={t('nav.title')} />
      <ScrollArea className="min-h-0 flex-1">
        <ul>
          {items.map((item) => {
            const current = item.proposalId === selectedId
            return (
              <li key={item.proposalId} className="border-border border-b" data-testid="proposal-item">
                <button
                  type="button"
                  aria-expanded={current}
                  onClick={() => onSelect(item.proposalId, { type: 'overview' })}
                  className={cn(
                    'hover:bg-accent flex w-full flex-col gap-1.5 px-3 py-2.5 text-left focus-visible:-outline-offset-2',
                    current && 'bg-accent',
                  )}
                >
                  <ReportedText value={item.title} className="text-sm font-medium break-words" />
                  <span className="text-muted-foreground flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <ReviewStatusBadge status={item.reviewStatus} />
                    <span className="whitespace-nowrap">{t('revision', { revision: item.proposalRevision })}</span>
                    <CommentCount count={item.openThreadCount} />
                  </span>
                </button>
                {current && (
                  <ul className="border-border border-t py-1" aria-label={t('nav.sections')}>
                    <SectionItem
                      icon={FileText}
                      label={t('section.overview')}
                      current={section.type === 'overview'}
                      count={openIn({ type: 'overview' })}
                      onClick={() => onSelect(item.proposalId, { type: 'overview' })}
                    />
                    <SectionItem
                      icon={Network}
                      label={t('section.architecture')}
                      current={section.type === 'architecture'}
                      count={openIn({ type: 'architecture' })}
                      onClick={() => onSelect(item.proposalId, { type: 'architecture' })}
                    />
                    <SectionItem
                      icon={Route}
                      label={t('section.impact')}
                      current={section.type === 'impact'}
                      // Comments on components are counted where they are drawn.
                      count={0}
                      onClick={() => onSelect(item.proposalId, { type: 'impact' })}
                    />
                    {diagrams.map((diagram) => {
                      const own: Section = { type: 'diagram', diagramId: diagram.diagramId }
                      return (
                        <SectionItem
                          key={diagram.diagramId}
                          icon={Shapes}
                          label={diagram.title}
                          reported
                          current={sameSection(section, own)}
                          count={openIn(own)}
                          onClick={() => onSelect(item.proposalId, own)}
                        />
                      )
                    })}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
        {hasMore && (
          <Button variant="ghost" size="sm" className="m-2" disabled={isLoadingMore} onClick={onLoadMore}>
            {t('nav.loadMore')}
          </Button>
        )}
      </ScrollArea>
    </nav>
  )
}

function SectionItem({
  icon: Icon,
  label,
  reported = false,
  current,
  count,
  onClick,
}: {
  icon: LucideIcon
  label: string
  reported?: boolean
  current: boolean
  count: number
  onClick: () => void
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={current ? 'page' : undefined}
        onClick={onClick}
        className={cn(
          'hover:bg-accent text-muted-foreground flex min-h-8 w-full items-center gap-2 border-l-2 border-transparent px-3 text-left text-sm focus-visible:-outline-offset-2',
          current && 'border-foreground text-foreground font-medium',
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {reported ? <ReportedText value={label} className="min-w-0 break-words" /> : label}
        <CommentCount count={count} />
      </button>
    </li>
  )
}
