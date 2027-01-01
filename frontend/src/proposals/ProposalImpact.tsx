import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import type { ComponentId, FeedbackAnchor, Proposal } from '@/api/types'
import type { ArchitectureModel } from '@/canvas/graphProjection'
import { ReportedText } from '@/i18n'
import { cn } from '@/lib/utils'

import { CommentCount } from './CommentCount'
import { anchorKey, annotationNote } from './anchors'
import { chainTo, impactChain, type ImpactItem } from './impactChain'
import { CHANGE_SIGN } from './signatures'

export interface ProposalImpactProps {
  model: ArchitectureModel
  proposal: Proposal
  selected: FeedbackAnchor
  commentCounts: ReadonlyMap<string, number>
  onSelect: (anchor: FeedbackAnchor) => void
}

/** What a proposal may affect, one column per step away from the change. */
export function ProposalImpact({ model, proposal, selected, commentCounts, onSelect }: ProposalImpactProps) {
  const { t } = useTranslation('proposals')
  const steps = useMemo(() => impactChain(model, proposal.diagrams), [model, proposal.diagrams])
  const chain = useMemo(
    () => (selected.type === 'component' ? chainTo(steps, selected.id) : new Set<ComponentId>()),
    [steps, selected],
  )
  const names = new Map(steps.flat().map(({ component }) => [component.componentId, component.name]))
  const containers = new Map(model.components.map((one) => [one.componentId, one.name]))
  const affected = steps.slice(1).flat().length

  return (
    <div className="flex h-full flex-col" data-testid="proposal-impact">
      <div className="border-border text-muted-foreground shrink-0 border-b px-3 py-2 text-sm">
        <p className="text-foreground font-medium">
          {steps.length === 0
            ? t('impact.noChange')
            : affected === 0
              ? t('impact.none')
              : t('impact.affected', { count: affected })}
        </p>
        <p>{t('impact.basis')}</p>
      </div>
      <ol className="flex min-h-0 flex-1 overflow-auto">
        {steps.map((step, index) => (
          <li
            key={index}
            className="border-border flex h-max min-h-full w-64 shrink-0 flex-col gap-2 border-r p-3"
            data-testid="impact-step"
          >
            <h3 className="text-sm font-semibold">{index === 0 ? t('impact.change') : t('impact.step', { step: index })}</h3>
            <ul className="space-y-2">
              {step.map((item) => {
                const anchor = { type: 'component' as const, id: item.component.componentId }
                const key = anchorKey(anchor)
                const note = annotationNote(anchor, proposal)
                const parent = item.component.parentComponentId && containers.get(item.component.parentComponentId)
                return (
                  <li key={key}>
                    <button
                      type="button"
                      aria-pressed={anchorKey(selected) === key}
                      data-in-chain={chain.has(anchor.id)}
                      onClick={() => onSelect(anchor)}
                      className={cn(
                        'bg-card border-graphite-600 hover:bg-accent aria-pressed:bg-accent flex w-full flex-col gap-1 rounded-md border px-2.5 py-2 text-left text-sm',
                        index === 0 && 'border-state-planned border-dashed',
                        chain.has(anchor.id) && 'outline-foreground outline-2',
                      )}
                    >
                      {parent && <ReportedText value={parent} className="text-muted-foreground text-xs break-words" />}
                      <span className="flex w-full items-center gap-2">
                        <ReportedText value={item.component.name} className="min-w-0 font-medium break-words" />
                        <CommentCount count={commentCounts.get(key)} />
                      </span>
                      <Reason item={item} names={names} />
                      {note && <ReportedText value={note} className="border-border mt-1 border-t pt-1 text-xs whitespace-pre-line break-words" />}
                    </button>
                  </li>
                )
              })}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Reason({ item, names }: { item: ImpactItem; names: ReadonlyMap<ComponentId, string> }) {
  const { t } = useTranslation('proposals')
  if (item.cause) {
    const operation = item.cause === 'relationship' || item.cause === 'classes' ? 'modify' : item.cause
    return (
      <span className="text-xs">
        <span aria-hidden="true" className="text-state-planned mr-1 font-mono font-bold">
          {CHANGE_SIGN[operation]}
        </span>
        {t(`impact.cause.${item.cause}`)}
      </span>
    )
  }
  return (
    <span className="text-muted-foreground flex flex-col text-xs">
      {item.links.map(({ from, relationship }) => (
        <span key={JSON.stringify([from, relationship.relationshipId])} className="break-words">
          {t('impact.uses')} <ReportedText value={names.get(from) ?? from} className="text-foreground" />
          {relationship.label && (
            <>
              {' · '}
              <ReportedText value={relationship.label} />
            </>
          )}
        </span>
      ))}
    </span>
  )
}
