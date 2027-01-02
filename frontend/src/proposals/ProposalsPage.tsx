import { getRouteApi } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useArchitecture } from '@/api/queries'
import type { FeedbackAnchor, ProjectId } from '@/api/types'
import { useLiveStream } from '@/api/useLiveStream'
import { ArchitectureCanvas } from '@/canvas/ArchitectureCanvas'
import { DEFAULT_GRAPH_ORIENTATION, type GraphOrientation } from '@/canvas/graphOrientation'
import type { ArchitectureModel } from '@/canvas/graphProjection'
import { AsyncState } from '@/components/AsyncState'
import { PaneHeader } from '@/components/workspace/PaneHeader'
import { WorkspaceLayout } from '@/components/workspace/WorkspaceLayout'
import { Button } from '@/components/ui/button'
import { ReportedText } from '@/i18n'
import type { ProposalsSearch } from '@/routes/searchParams'
import { CanvasViewBoundary } from '@/views/CanvasViewBoundary'

import { ClassDiagramCanvas } from './ClassDiagramCanvas'
import { FeedbackPane, type Drafts } from './FeedbackPane'
import { ProposalImpact } from './ProposalImpact'
import { ProposalNav } from './ProposalNav'
import { ProposalOverview } from './ProposalOverview'
import { ProposalsHeader } from './ProposalsHeader'
import { openThreadCounts } from './anchors'
import { affectedExcerpt, proposalArchitecture, proposalCollapsedIds } from './proposalOverlay'
import { useProposal, useProposalFeedback, useProposals, useReviewStatusSync } from './queries'
import { defaultAnchor, sameSection, sectionOfAnchor, type Section } from './sections'

const route = getRouteApi('/projects/$projectId/proposals')

/**
 * `/projects/$projectId/proposals` — read a proposal and answer it.
 *
 * A proposal is drawn over the applied architecture but never enters it; the
 * only thing this page writes is the user's own feedback (ADR 0046).
 */
export function ProposalsPage() {
  const { t } = useTranslation('proposals')
  const { projectId } = route.useParams()
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const list = useProposals(projectId)
  useLiveStream(projectId)

  const pageTitle = t('header.pageTitle', { projectId })
  useEffect(() => {
    const previousTitle = document.title
    document.title = pageTitle
    return () => {
      document.title = previousTitle
    }
  }, [pageTitle])

  const items = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data])
  const fallbackId = (items.find((one) => one.reviewStatus === 'pending') ?? items[0])?.proposalId

  // Pinned in the URL right away: answering the first pending proposal must not
  // replace it with the next one under the user's hands.
  useEffect(() => {
    if (search.proposal === undefined && fallbackId !== undefined) {
      void navigate({ search: (previous) => ({ ...previous, proposal: fallbackId }), replace: true })
    }
  }, [search.proposal, fallbackId, navigate])

  return (
    <>
      <ProposalsHeader projectId={projectId} />
      <main className="flex min-h-0 flex-1 flex-col">
        <AsyncState
          isPending={list.isPending}
          isError={list.isError && list.data === undefined}
          error={list.error}
          isEmpty={items.length === 0 && search.proposal === undefined}
          emptyTitle={t('empty.title')}
          emptyDescription={t('empty.description')}
          onRetry={() => void list.refetch()}
          className="m-6"
        >
          {search.proposal !== undefined && (
            <ProposalWorkspace
              // Drafts and the picked point belong to one proposal of one project.
              key={JSON.stringify([projectId, search.proposal])}
              projectId={projectId}
              proposalId={search.proposal}
              search={search}
              list={list}
            />
          )}
        </AsyncState>
      </main>
    </>
  )
}

function ProposalWorkspace({
  projectId,
  proposalId,
  search,
  list,
}: {
  projectId: ProjectId
  proposalId: string
  search: ProposalsSearch
  list: ReturnType<typeof useProposals>
}) {
  const { t } = useTranslation('proposals')
  const navigate = route.useNavigate()
  const proposal = useProposal(projectId, proposalId)
  const feedback = useProposalFeedback(projectId, proposalId)
  const listed = list.data?.pages.flatMap((page) => page.items).find((one) => one.proposalId === proposalId)
  useReviewStatusSync(projectId, listed?.reviewStatus, feedback.data?.reviewStatus)
  const architecture = useArchitecture(projectId)
  const [wholeArchitecture, setWholeArchitecture] = useState(false)
  const [drafts, setDrafts] = useState<Drafts>({})
  const [picked, setPicked] = useState<FeedbackAnchor | null>(null)

  const diagrams = proposal.data?.proposal.diagrams ?? []
  const diagram = search.section === 'diagram' ? diagrams.find((one) => one.diagramId === search.diagram) : undefined
  const section: Section = diagram
    ? { type: 'diagram', diagramId: diagram.diagramId }
    : { type: search.section === 'architecture' || search.section === 'impact' ? search.section : 'overview' }
  const anchor = picked ?? defaultAnchor(section)

  const threads = feedback.data?.threads
  const commentCounts = useMemo(() => openThreadCounts(threads ?? []), [threads])
  const model = useMemo(
    () => (architecture.data && proposal.data ? proposalArchitecture(architecture.data, proposal.data) : undefined),
    [architecture.data, proposal.data],
  )

  const open = (nextId: string, next: Section) => {
    setPicked(null)
    void navigate({
      search: {
        proposal: nextId,
        section: next.type === 'overview' ? undefined : next.type,
        diagram: next.type === 'diagram' ? next.diagramId : undefined,
      },
    })
  }
  const pick = useCallback((next: FeedbackAnchor) => setPicked(next), [])
  const goTo = (next: FeedbackAnchor) => {
    const target = sectionOfAnchor(next)
    if (!sameSection(target, section)) open(proposalId, target)
    setPicked(next)
  }

  const title =
    section.type === 'diagram' ? <ReportedText value={diagram?.title ?? ''} /> : t(`section.${section.type}`)

  return (
    <WorkspaceLayout
      leftLabel={t('nav.title')}
      rightLabel={t('comments.pane')}
      left={
        <ProposalNav
          items={list.data?.pages.flatMap((page) => page.items) ?? []}
          selectedId={proposalId}
          section={section}
          diagrams={diagrams}
          threads={threads ?? []}
          hasMore={list.hasNextPage}
          isLoadingMore={list.isFetchingNextPage}
          onLoadMore={() => void list.fetchNextPage()}
          onSelect={open}
        />
      }
      center={
        <section className="pane-surface" aria-label={t('section.label')}>
          <PaneHeader
            title={proposal.data?.proposal.title ?? t('nav.title')}
            // A reported title is prose, not a pane label.
            className="[&_.pane-heading]:text-foreground [&_.pane-heading]:shrink [&_.pane-heading]:truncate [&_.pane-heading]:text-sm [&_.pane-heading]:tracking-normal [&_.pane-heading]:normal-case"
            actions={<span className="text-muted-foreground text-xs">{t('notApplied')}</span>}
          />
          <div className="border-border flex h-10 shrink-0 items-center gap-3 border-b px-3">
            <h2 className="min-w-0 truncate text-sm font-semibold">{title}</h2>
            {section.type === 'architecture' && (
              <div className="ml-auto flex gap-1" role="group" aria-label={t('architecture.scope')}>
                {[false, true].map((whole) => (
                  <Button
                    key={String(whole)}
                    variant={wholeArchitecture === whole ? 'secondary' : 'ghost'}
                    size="xs"
                    aria-pressed={wholeArchitecture === whole}
                    onClick={() => setWholeArchitecture(whole)}
                  >
                    {t(whole ? 'architecture.whole' : 'architecture.affected')}
                  </Button>
                ))}
              </div>
            )}
            {section.type === 'diagram' && (
              <>
                <ChangeLegend />
                <Button variant="outline" size="xs" className="ml-auto" onClick={() => setPicked(null)}>
                  {t('diagram.commentWhole')}
                </Button>
              </>
            )}
          </div>
          <div className="min-h-0 flex-1">
            <AsyncState
              isPending={proposal.isPending}
              isError={proposal.isError}
              error={proposal.error}
              emptyTitle=""
              onRetry={() => void proposal.refetch()}
              className="m-4"
            >
              {proposal.data && section.type === 'overview' && (
                <ProposalOverview
                  response={proposal.data}
                  architecture={architecture.data}
                  reviews={feedback.data?.reviews ?? []}
                  selected={anchor}
                  commentCounts={commentCounts}
                  onSelect={pick}
                />
              )}
              {(section.type === 'architecture' || section.type === 'impact') && (
                <AsyncState
                  isPending={architecture.isPending}
                  isError={architecture.isError && model === undefined}
                  error={architecture.error}
                  isEmpty={model !== undefined && model.components.length === 0 && model.overlay?.total === 0}
                  emptyTitle={t('architecture.emptyTitle')}
                  onRetry={() => void architecture.refetch()}
                  className="m-4"
                >
                  {model && proposal.data && section.type === 'impact' && (
                    <ProposalImpact
                      model={model}
                      proposal={proposal.data.proposal}
                      selected={anchor}
                      commentCounts={commentCounts}
                      onSelect={pick}
                    />
                  )}
                  {model && section.type === 'architecture' && (
                    <ProposedArchitecture projectId={projectId} proposalId={proposalId} model={model} whole={wholeArchitecture} anchor={anchor} onSelect={setPicked} />
                  )}
                </AsyncState>
              )}
              {diagram && (
                <ClassDiagramCanvas
                  key={diagram.diagramId}
                  diagram={diagram}
                  selected={anchor}
                  commentCounts={commentCounts}
                  onSelect={pick}
                />
              )}
            </AsyncState>
          </div>
        </section>
      }
      right={
        proposal.data ? (
          <FeedbackPane
            projectId={projectId}
            proposal={proposal.data.proposal}
            proposalRevision={proposal.data.proposalRevision}
            feedback={feedback.data}
            architecture={architecture.data}
            anchor={anchor}
            onSelectAnchor={goTo}
            drafts={drafts}
            onDraftsChange={setDrafts}
          />
        ) : (
          <div className="pane-surface" />
        )
      }
    />
  )
}

function ProposedArchitecture({
  projectId,
  proposalId,
  model,
  whole,
  anchor,
  onSelect,
}: {
  projectId: ProjectId
  proposalId: string
  model: ArchitectureModel
  whole: boolean
  anchor: FeedbackAnchor
  onSelect: (anchor: FeedbackAnchor | null) => void
}) {
  const [orientation, setOrientation] = useState<GraphOrientation>(DEFAULT_GRAPH_ORIENTATION)
  const shown = useMemo(() => (whole ? model : affectedExcerpt(model)), [whole, model])
  const collapsedDefaults = useMemo(() => proposalCollapsedIds(shown), [shown])
  const viewId = JSON.stringify(['proposal', proposalId, whole])
  return (
    // Its own canvas view: camera and folding of the cockpit stay untouched.
    <CanvasViewBoundary key={viewId} projectId={projectId} viewId={viewId} collapsedDefaults={collapsedDefaults}>
      <ArchitectureCanvas
        projectId={projectId}
        model={shown}
        selectedComponentId={anchor.type === 'component' ? anchor.id : undefined}
        selectedRelationshipId={anchor.type === 'relationship' ? anchor.id : undefined}
        onSelectComponent={(id) => onSelect(id === null ? null : { type: 'component', id })}
        onSelectRelationship={(id) => onSelect(id === null ? null : { type: 'relationship', id })}
        orientation={orientation}
        onOrientationChange={setOrientation}
      />
    </CanvasViewBoundary>
  )
}

function ChangeLegend() {
  const { t } = useTranslation('proposals')
  return (
    <ul className="text-muted-foreground flex shrink-0 gap-3 text-xs" aria-label={t('diagram.legend')}>
      {(
        [
          ['add', '+'],
          ['modify', '~'],
          ['remove', '−'],
        ] as const
      ).map(([change, sign]) => (
        <li key={change}>
          <span aria-hidden="true" className="text-state-planned mr-1 font-mono font-bold">
            {sign}
          </span>
          {t(`change.${change}`)}
        </li>
      ))}
    </ul>
  )
}
