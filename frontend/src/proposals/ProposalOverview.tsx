import { TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type {
  ArchitectureResponse,
  FeedbackAnchor,
  ProposalOperation,
  ProposalResponse,
  ProposalReview,
} from '@/api/types'
import { SafeMarkdown } from '@/components/workspace/inspector/SafeMarkdown'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ReportedText, ReportedTime } from '@/i18n'

import { CommentCount } from './CommentCount'
import { anchorKey, annotationNote, describeAnchor } from './anchors'
import { conflictingOperations, operationTarget } from './proposalOverlay'
import { CHANGE_SIGN } from './signatures'

export interface ProposalOverviewProps {
  response: ProposalResponse
  architecture: ArchitectureResponse | undefined
  reviews: readonly ProposalReview[]
  selected: FeedbackAnchor
  commentCounts: ReadonlyMap<string, number>
  onSelect: (anchor: FeedbackAnchor) => void
}

/** The written part of a proposal: why, what changes, what no longer fits. */
export function ProposalOverview({
  response,
  architecture,
  reviews,
  selected,
  commentCounts,
  onSelect,
}: ProposalOverviewProps) {
  const { t } = useTranslation('proposals')
  const { proposal, conflicts } = response
  const conflicting = conflictingOperations(conflicts)

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-4xl space-y-8 px-6 py-6">
        <dl className="border-border grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-px overflow-hidden rounded-md border text-sm">
          <Fact label={t('overview.revision')}>{response.proposalRevision}</Fact>
          <Fact label={t('overview.baseRevision')}>
            {response.baseModelRevision === response.modelRevision
              ? response.baseModelRevision
              : t('overview.baseRevisionOutdated', { base: response.baseModelRevision, current: response.modelRevision })}
          </Fact>
          <Fact label={t('overview.agent')}>
            <ReportedText value={response.agentId} className="font-mono break-all" />
          </Fact>
          <Fact label={t('overview.reportedAt')}>
            <ReportedTime value={response.reportedAt} display="relative" />
          </Fact>
        </dl>

        {conflicts.length > 0 && (
          <section role="alert" className="border-destructive rounded-md border px-4 py-3 text-sm">
            <h3 className="flex items-center gap-2 font-semibold">
              <TriangleAlert className="text-destructive size-4" aria-hidden="true" />
              {t('overview.conflictsTitle')}
            </h3>
            <p className="text-muted-foreground mt-1">{t('overview.conflictsDescription')}</p>
            <ul className="mt-2 space-y-1">
              {conflicts.map((one) => (
                <li key={`${one.pointer}:${one.code}`}>
                  <ReportedText value={one.pointer} className="font-mono text-xs" />{' '}
                  <ReportedText value={one.message} />
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h3 className="mb-2 text-base font-semibold">{t('overview.summary')}</h3>
          <SafeMarkdown className="max-w-prose">{proposal.summary}</SafeMarkdown>
        </section>

        <section>
          <h3 className="mb-2 text-base font-semibold">{t('overview.operations')}</h3>
          {proposal.operations.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('overview.noOperations')}</p>
          ) : (
            <table className="w-full table-fixed border-collapse text-sm">
              <thead>
                <tr className="text-muted-foreground border-border border-b text-left text-xs">
                  <th className="w-28 py-2 font-medium">{t('overview.change')}</th>
                  <th className="py-2 font-medium">{t('overview.element')}</th>
                  <th className="py-2 font-medium">{t('overview.details')}</th>
                </tr>
              </thead>
              <tbody>
                {proposal.operations.map((operation, index) => {
                  const target = operationTarget(operation)
                  const anchor = { type: target.targetKind, id: target.targetId }
                  const key = anchorKey(anchor)
                  const { label, description } = describeAnchor(anchor, proposal, architecture)
                  // An update lists its fields below; the applied text is not its reason.
                  const reason = target.operation === 'add' ? description : annotationNote(anchor, proposal)
                  return (
                    <tr key={index} className="border-border border-b align-top" data-testid="proposal-operation">
                      <td className="py-2">
                        <span aria-hidden="true" className="text-state-planned mr-1.5 font-mono font-bold">
                          {CHANGE_SIGN[target.operation]}
                        </span>
                        {t(`change.${target.operation}`)}
                      </td>
                      <td className="py-1 pr-3">
                        <button
                          type="button"
                          aria-pressed={anchorKey(selected) === key}
                          onClick={() => onSelect(anchor)}
                          className="hover:bg-accent aria-pressed:bg-accent flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left"
                        >
                          <span className="min-w-0">
                            <ReportedText value={label} className="font-medium break-words" />
                            <span className="text-muted-foreground block text-xs">{t(`anchor.${target.targetKind}`)}</span>
                          </span>
                          <CommentCount count={commentCounts.get(key)} />
                        </button>
                      </td>
                      <td className="text-muted-foreground space-y-1 py-2 break-words">
                        {conflicting.has(index) && (
                          <p className="text-foreground flex items-center gap-1.5">
                            <TriangleAlert className="text-destructive size-3.5 shrink-0" aria-hidden="true" />
                            {t('overview.conflicting')}
                          </p>
                        )}
                        {reason && <ReportedText value={reason} className="block whitespace-pre-line" />}
                        <FieldChanges operation={operation} architecture={architecture} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </section>

        {reviews.length > 0 && (
          <section>
            <h3 className="mb-2 text-base font-semibold">{t('overview.reviews')}</h3>
            <ol className="space-y-3">
              {[...reviews].reverse().map((review) => (
                <li key={review.reviewId} className="border-border border-l-2 pl-3 text-sm">
                  <p>
                    <span className="font-medium">{t(`reviewStatus.${review.decision}`)}</span>{' '}
                    <span className="text-muted-foreground">
                      {t('revision', { revision: review.proposalRevision })} ·{' '}
                      <ReportedTime value={review.createdAt} display="relative" />
                      {review.agentId && <> · {t('overview.recordedFromChat', { agent: review.agentId })}</>}
                    </span>
                  </p>
                  {review.note && <p className="mt-1 whitespace-pre-wrap">{review.note}</p>}
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </ScrollArea>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-card outline-border px-3 py-2 outline-1">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="mt-0.5 tabular-nums">{children}</dd>
    </div>
  )
}

/** `field: before → after` for an update; field names are contract words. */
function FieldChanges({
  operation,
  architecture,
}: {
  operation: ProposalOperation
  architecture: ArchitectureResponse | undefined
}) {
  if (operation.op !== 'component.update' && operation.op !== 'relationship.update') return null
  const before: object | undefined =
    operation.op === 'component.update'
      ? architecture?.components.find((one) => one.componentId === operation.componentId)
      : architecture?.relationships.find((one) => one.relationshipId === operation.relationshipId)
  return (
    <ul className="space-y-0.5 font-mono text-xs">
      {Object.entries(operation.set).map(([field, value]) => (
        <li key={field}>
          <ReportedText
            value={`${field}: ${fieldText((before as Record<string, unknown> | undefined)?.[field])} → ${fieldText(value)}`}
          />
        </li>
      ))}
    </ul>
  )
}

function fieldText(value: unknown): string {
  if (value === undefined || value === null || value === '') return '∅'
  return typeof value === 'string' ? value : JSON.stringify(value)
}
