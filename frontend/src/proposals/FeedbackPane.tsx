import { Bot, Check, CornerDownRight, RotateCcw, User } from 'lucide-react'
import { useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { isProblemError } from '@/api/problem'
import type {
  ArchitectureResponse,
  FeedbackAnchor,
  FeedbackThread,
  ProjectId,
  Proposal,
  ProposalFeedback,
  ProposalReview,
} from '@/api/types'
import { ErrorDescription } from '@/components/ErrorDescription'
import { PaneHeader } from '@/components/workspace/PaneHeader'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ReportedText, ReportedTime } from '@/i18n'
import { cn } from '@/lib/utils'

import { ReviewStatusBadge } from './ReviewStatusBadge'
import { anchorKey, describeAnchor } from './anchors'
import { useFeedbackWrite } from './queries'
import { randomUuid } from './randomUuid'

const MAX_LENGTH = 4000

export interface FeedbackPaneProps {
  projectId: ProjectId
  proposal: Proposal
  /** The revision on screen; a comment on an outdated one is refused. */
  proposalRevision: number
  feedback: ProposalFeedback | undefined
  architecture: ArchitectureResponse | undefined
  anchor: FeedbackAnchor
  onSelectAnchor: (anchor: FeedbackAnchor) => void
  /** Unsent text by point, thread or review; kept outside so folding the pane never loses it. */
  drafts: Drafts
  onDraftsChange: (update: (previous: Drafts) => Drafts) => void
}

export type Drafts = Record<string, string>

/** Right pane: everything the user tells the agent about this proposal. */
export function FeedbackPane({
  projectId,
  proposal,
  proposalRevision,
  feedback,
  architecture,
  anchor,
  onSelectAnchor,
  drafts,
  onDraftsChange,
}: FeedbackPaneProps) {
  const { t } = useTranslation('proposals')
  const [showAll, setShowAll] = useState(false)
  const draft = (key: string) => ({
    value: drafts[key] ?? '',
    onChange: (value: string) => onDraftsChange((previous) => ({ ...previous, [key]: value })),
  })

  const key = anchorKey(anchor)
  const target = describeAnchor(anchor, proposal, architecture)
  const threads = feedback?.threads ?? []
  const own = threads.filter((thread) => anchorKey(thread.anchor) === key)
  const visible = [...(showAll ? threads : own)].sort(
    (a, b) => Number(a.status === 'resolved') - Number(b.status === 'resolved'),
  )
  const proposalId = proposal.proposalId

  return (
    <section className="pane-surface" aria-label={t('comments.pane')}>
      <PaneHeader title={t('comments.pane')} actions={feedback && <ReviewStatusBadge status={feedback.reviewStatus} />} />

      <div className="border-border space-y-2 border-b px-3 py-3" data-testid="comment-target">
        <p className="text-muted-foreground text-xs">{t(`anchor.${anchor.type}`)}</p>
        <ReportedText value={target.label} className="block text-sm font-medium break-words" />
        {target.previous !== undefined && (
          <p className="text-muted-foreground font-mono text-xs break-words">
            {t('comments.previously')} <ReportedText value={target.previous} className="line-through" />
          </p>
        )}
        {target.description && (
          <ReportedText value={target.description} className="text-muted-foreground block max-h-32 overflow-y-auto text-sm whitespace-pre-line" />
        )}
        <Composer
          key={key}
          label={t('comments.new')}
          submitLabel={t('comments.send')}
          {...draft(key)}
          projectId={projectId}
          request={(body, ids) => ({
            path: 'threads',
            body: { proposalId, proposalRevision, threadId: ids[0], messageId: ids[1], anchor, body },
          })}
        />
      </div>

      <div className="border-border flex h-9 shrink-0 items-stretch border-b px-3" role="group" aria-label={t('comments.filter')}>
        {[false, true].map((all) => (
          <button
            key={String(all)}
            type="button"
            aria-pressed={showAll === all}
            onClick={() => setShowAll(all)}
            className="text-muted-foreground aria-pressed:text-foreground aria-pressed:border-foreground border-b-2 border-transparent px-2 text-sm focus-visible:-outline-offset-2"
          >
            {t(all ? 'comments.all' : 'comments.here', { count: all ? threads.length : own.length })}
          </button>
        ))}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {visible.length === 0 ? (
          <p className="text-muted-foreground px-3 py-4 text-sm">{t('comments.empty')}</p>
        ) : (
          <ul>
            {visible.map((thread) => (
              <Thread
                key={thread.threadId}
                thread={thread}
                projectId={projectId}
                proposalId={proposalId}
                anchorLabel={describeAnchor(thread.anchor, proposal, architecture).label}
                showAnchor={showAll}
                onSelectAnchor={onSelectAnchor}
                draft={draft(`thread:${thread.threadId}`)}
              />
            ))}
          </ul>
        )}
      </ScrollArea>

      <ReviewForm {...draft('review')} projectId={projectId} proposalId={proposalId} proposalRevision={proposalRevision} />
    </section>
  )
}

interface Draft {
  value: string
  onChange: (value: string) => void
}

type FeedbackRequest = Parameters<ReturnType<typeof useFeedbackWrite>['mutate']>[0]

/**
 * IDs that stay the same while the content does, so sending again after a lost
 * answer is recognised as the same message instead of creating a second one.
 */
function useStableIds(): (content: string) => [string, string] {
  const last = useRef<{ content: string; ids: [string, string] } | null>(null)
  return (content) => {
    if (last.current?.content !== content) last.current = { content, ids: [randomUuid(), randomUuid()] }
    return last.current.ids
  }
}

function Composer({
  label,
  submitLabel,
  value,
  onChange,
  projectId,
  request,
}: Draft & {
  label: string
  submitLabel: string
  projectId: ProjectId
  request: (body: string, ids: [string, string]) => FeedbackRequest
}) {
  const write = useFeedbackWrite(projectId)
  const idsFor = useStableIds()
  const body = value.trim()

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (body === '' || write.isPending) return
    write.mutate(request(body, idsFor(body)), { onSuccess: () => onChange('') })
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <TextArea label={label} value={value} onChange={onChange} onSubmit={submit} />
      <WriteError error={write.error} />
      <Button type="submit" size="sm" disabled={body === '' || write.isPending}>
        {submitLabel}
      </Button>
    </form>
  )
}

function TextArea({ label, value, onChange, onSubmit, rows = 2 }: Draft & { label: string; onSubmit?: () => void; rows?: number }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        maxLength={MAX_LENGTH}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            onSubmit?.()
          }
        }}
        className="border-graphite-600 bg-background placeholder:text-muted-foreground block max-h-48 w-full resize-y rounded-md border px-2.5 py-2 text-sm"
      />
    </div>
  )
}

/** A refused write keeps the text; an outdated revision gets its own words. */
function WriteError({ error }: { error: unknown }) {
  const { t } = useTranslation('proposals')
  if (!error) return null
  return (
    <p role="alert" className="text-sm">
      {isProblemError(error) && error.code === 'revision_conflict' ? t('comments.outdated') : <ErrorDescription error={error} />}
    </p>
  )
}

function Thread({
  thread,
  projectId,
  proposalId,
  anchorLabel,
  showAnchor,
  onSelectAnchor,
  draft,
}: {
  thread: FeedbackThread
  projectId: ProjectId
  proposalId: string
  anchorLabel: string
  showAnchor: boolean
  onSelectAnchor: (anchor: FeedbackAnchor) => void
  draft: Draft
}) {
  const { t } = useTranslation('proposals')
  const status = useFeedbackWrite(projectId)
  const [replying, setReplying] = useState(draft.value !== '')
  const resolved = thread.status === 'resolved'
  const { threadId } = thread

  return (
    <li className="border-border space-y-2 border-b px-3 py-3" data-testid="feedback-thread" data-status={thread.status}>
      {showAnchor && (
        <button
          type="button"
          disabled={thread.anchorMissing}
          onClick={() => onSelectAnchor(thread.anchor)}
          className="flex max-w-full items-center gap-1.5 rounded-sm text-left text-xs enabled:underline enabled:underline-offset-4"
        >
          <CornerDownRight className="size-3.5 shrink-0" aria-hidden="true" />
          <ReportedText value={anchorLabel} className="truncate" />
        </button>
      )}
      <p className="text-muted-foreground text-xs">
        {t(`threadStatus.${thread.status}`)} · {t('revision', { revision: thread.proposalRevision })}
        {thread.anchorMissing && ` · ${t('comments.anchorMissing')}`}
      </p>
      <ol className={cn('space-y-3', resolved && 'text-muted-foreground')}>
        {thread.messages.map((message) => {
          const Icon = message.author === 'user' ? User : Bot
          return (
            <li key={message.messageId} className={cn('border-l-2 pl-2.5', message.author === 'user' ? 'border-graphite-400' : 'border-state-active')}>
              <p className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
                <Icon className="size-3.5" aria-hidden="true" />
                {message.author === 'user' ? t('comments.you') : <ReportedText value={message.agentId ?? ''} className="font-mono" />}
                <ReportedTime value={message.createdAt} display="relative" />
              </p>
              <ReportedText value={message.body} className="mt-0.5 block text-sm break-words whitespace-pre-wrap" />
            </li>
          )
        })}
      </ol>
      <WriteError error={status.error} />
      {replying && (
        <Composer
          label={t('comments.reply')}
          submitLabel={t('comments.reply')}
          {...draft}
          onChange={(value) => {
            draft.onChange(value)
            if (value === '') setReplying(false)
          }}
          projectId={projectId}
          request={(body, ids) => ({ path: 'messages', body: { proposalId, threadId, messageId: ids[0], body } })}
        />
      )}
      <div className="flex gap-2">
        {!replying && (
          <Button variant="outline" size="xs" onClick={() => setReplying(true)}>
            {t('comments.reply')}
          </Button>
        )}
        <Button
          variant="outline"
          size="xs"
          disabled={status.isPending}
          onClick={() => status.mutate({ path: 'status', body: { proposalId, threadId, status: resolved ? 'open' : 'resolved' } })}
        >
          {resolved ? <RotateCcw aria-hidden="true" /> : <Check aria-hidden="true" />}
          {t(resolved ? 'comments.reopen' : 'comments.resolve')}
        </Button>
      </div>
    </li>
  )
}

/** The verdict on the whole proposal; this is what hands the turn to the agent. */
function ReviewForm({
  value,
  onChange,
  projectId,
  proposalId,
  proposalRevision,
}: Draft & { projectId: ProjectId; proposalId: string; proposalRevision: number }) {
  const { t } = useTranslation('proposals')
  const write = useFeedbackWrite(projectId)
  const idsFor = useStableIds()

  const decide = (decision: ProposalReview['decision']) => {
    const text = value.trim()
    write.mutate(
      {
        path: 'reviews',
        body: {
          proposalId,
          proposalRevision,
          reviewId: idsFor(JSON.stringify([proposalRevision, decision, text]))[0],
          decision,
          note: text === '' ? null : text,
        },
      },
      { onSuccess: () => onChange('') },
    )
  }

  return (
    <div className="border-border shrink-0 space-y-2 border-t px-3 py-3" role="group" aria-label={t('review.title')}>
      <p className="text-sm font-medium">{t('review.title')}</p>
      <TextArea label={t('review.note')} value={value} onChange={onChange} />
      <WriteError error={write.error} />
      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" className="col-span-2" disabled={write.isPending} onClick={() => decide('changes_requested')}>
          {t('review.requestChanges')}
        </Button>
        <Button size="sm" variant="outline" disabled={write.isPending} onClick={() => decide('accepted')}>
          {t('review.accept')}
        </Button>
        <Button size="sm" variant="outline" disabled={write.isPending} onClick={() => decide('rejected')}>
          {t('review.reject')}
        </Button>
      </div>
    </div>
  )
}
