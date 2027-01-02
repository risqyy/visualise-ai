import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import type { ArchitectureResponse, FeedbackThread, ProposalFeedback, ProposalResponse, ThreadCreateRequest } from '@/api/types'
import { PROJECT_ID, architectureResponse, component, createFakeFetch } from '@/test/fixtures'
import { renderApp } from '@/test/renderApp'
import { useUiStore } from '@/state/uiStore'

import { PROPOSAL_ID, feedbackOf, proposalResponse } from './fixtures'

const BASE = `/api/v1/projects/${PROJECT_ID}`
const DIAGRAM_URL = `/projects/${PROJECT_ID}/proposals?${new URLSearchParams({ proposal: PROPOSAL_ID, section: 'diagram', diagram: 'classes' }).toString()}`

/** The first diagram of a run also loads the layout engine. */
const LAYOUT_TIMEOUT = { timeout: 4000 }

interface Write {
  path: string
  body: Record<string, unknown>
}

/** The read fixtures plus a feedback store that records what was sent. */
function server({
  feedback = feedbackOf(),
  refuse,
  proposal = proposalResponse,
  architecture,
}: {
  feedback?: ProposalFeedback
  refuse?: () => Response | null
  proposal?: ProposalResponse
  architecture?: Pick<ArchitectureResponse, 'components' | 'relationships'>
} = {}) {
  const writes: Write[] = []
  let current = feedback
  const reads = createFakeFetch({
    [`${BASE}/proposals`]: () => Response.json({
      projectId: PROJECT_ID,
      modelRevision: 3,
      projectPosition: 42,
      nextCursor: null,
      items: [
        {
          ...proposalResponse,
          reviewStatus: current.reviewStatus,
          proposalId: PROPOSAL_ID,
          title: proposalResponse.proposal.title,
          operationCount: 0,
          annotationCount: 0,
          diagramCount: 1,
        },
      ],
    }),
    [`${BASE}/proposal`]: proposal,
    ...(architecture && {
      [`${BASE}/architecture`]: { projectId: PROJECT_ID, modelRevision: 3, projectPosition: 42, activeChanges: [], ...architecture },
    }),
    [`${BASE}/proposal-feedback`]: () => Response.json(current),
  })
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return reads(input)
    const path = String(input).slice(`${BASE}/proposal-feedback/`.length)
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    writes.push({ path, body })
    const refused = refuse?.()
    if (refused) return refused
    if (path === 'threads') {
      const sent = body as unknown as ThreadCreateRequest
      const thread: FeedbackThread = {
        threadId: sent.threadId,
        anchor: sent.anchor,
        anchorMissing: false,
        proposalRevision: sent.proposalRevision,
        status: 'open',
        messages: [{ messageId: sent.messageId, author: 'user', runId: null, agentId: null, body: sent.body, createdAt: '2026-08-04T09:20:00Z' }],
      }
      current = { ...current, threads: [...current.threads, thread] }
    }
    if (path === 'reviews') current = { ...current, reviewStatus: 'changes_requested' }
    return Response.json(current)
  }) as typeof fetch
  const update = (next: ProposalFeedback) => {
    current = next
  }
  return { fetchImpl, writes, update }
}

/**
 * Focuses directly instead of clicking: without a layout engine every box is at
 * 0/0, so the pane splitter claims the pointer and the click never focuses.
 */
async function write(user: UserEvent, box: HTMLElement, text: string) {
  box.focus()
  await user.keyboard(text)
}

describe('proposals page', () => {
  it('opens the pending proposal and pins it in the address', async () => {
    const { router } = renderApp(`/projects/${PROJECT_ID}/proposals`, server())
    expect(await screen.findByText('switch statement')).toBeInTheDocument()
    expect(router.state.location.search).toMatchObject({ proposal: PROPOSAL_ID })
  })

  it('sends a comment on a single method to the agent and shows it there', async () => {
    const user = userEvent.setup()
    const api = server()
    renderApp(DIAGRAM_URL, api)

    await user.click(await screen.findByRole('button', { name: '+ price(cart: Cart): Money, geändert' }, LAYOUT_TIMEOUT))
    expect(within(screen.getByTestId('comment-target')).getByText('price(): int')).toBeInTheDocument()
    await write(user, screen.getByRole('textbox', { name: 'Kommentar zu diesem Punkt' }), 'Warum ohne Datum?')
    await user.click(screen.getByRole('button', { name: 'Kommentieren' }))

    expect(await screen.findByText('Warum ohne Datum?', { selector: 'span' })).toBeInTheDocument()
    expect(api.writes).toEqual([
      {
        path: 'threads',
        body: expect.objectContaining({
          proposalId: PROPOSAL_ID,
          proposalRevision: 2,
          anchor: { type: 'member', diagramId: 'classes', classId: 'service', memberId: 'price' },
          body: 'Warum ohne Datum?',
        }) as unknown,
      },
    ])
    expect(await screen.findByRole('button', { name: /^\+ price.*1 offener Kommentar$/ }, LAYOUT_TIMEOUT)).toBeInTheDocument()
  })

  it('shows the chain to an affected component and takes a comment on it', async () => {
    const user = userEvent.setup()
    const api = server({
      architecture: {
        components: [component({ componentId: 'db', name: 'Database' }), component({ componentId: 'api', name: 'API' })],
        relationships: [{ ...architectureResponse.relationships[0]!, relationshipId: 'r', sourceComponentId: 'api', targetComponentId: 'db', kind: 'data', label: 'SQL' }],
      },
      proposal: {
        ...proposalResponse,
        proposal: {
          ...proposalResponse.proposal,
          operations: [{ op: 'component.update', componentId: 'db', set: { name: 'Store' } }],
          annotations: [{ target: { type: 'component', id: 'api' }, note: 'Needs a new driver.' }],
        },
      },
    })
    renderApp(`/projects/${PROJECT_ID}/proposals?proposal=${encodeURIComponent(PROPOSAL_ID)}&section=impact`, api)
    const steps = await screen.findAllByTestId('impact-step')
    expect(within(steps[0]!).getByText('wird geändert')).toBeInTheDocument()
    const affected = within(steps[1]!).getByRole('button', { name: /API.*benutzt Database.*SQL.*Needs a new driver/ })
    await user.click(affected)
    expect(affected).toHaveAttribute('aria-pressed', 'true')
    expect(within(steps[0]!).getByRole('button')).toHaveAttribute('data-in-chain', 'true')
    expect(screen.getByTestId('comment-target')).toHaveTextContent('API')
  })

  it('offers classes, members and relations as separate comment targets', async () => {
    renderApp(DIAGRAM_URL, server())
    const canvas = within(await screen.findByTestId('class-diagram', {}, LAYOUT_TIMEOUT))
    expect(await canvas.findByRole('button', { name: 'PricingService' })).toBeInTheDocument()
    expect(canvas.getByRole('button', { name: '- cache: Map, neu' })).toBeInTheDocument()
    expect(canvas.getByRole('button', { name: 'reset()' })).toBeInTheDocument()
    expect(canvas.getByRole('button', { name: 'FlatStrategy → Strategy: + implementiert, neu' })).toBeInTheDocument()
  })

  it('keeps the text and its ID when sending fails, so a retry is not a second comment', async () => {
    const user = userEvent.setup()
    let fail = true
    const api = server({
      refuse: () =>
        fail
          ? Response.json(
              { type: 'about:blank', title: 'Conflict', status: 409, code: 'revision_conflict', detail: '', errors: [] },
              { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
            )
          : null,
    })
    renderApp(DIAGRAM_URL, api)
    await write(user, await screen.findByRole('textbox', { name: 'Kommentar zu diesem Punkt' }), 'Bitte trennen')
    await user.click(screen.getByRole('button', { name: 'Kommentieren' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('inzwischen überarbeitet')
    expect(screen.getByRole('textbox', { name: 'Kommentar zu diesem Punkt' })).toHaveValue('Bitte trennen')

    fail = false
    await user.click(screen.getByRole('button', { name: 'Kommentieren' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Kommentar zu diesem Punkt' })).toHaveValue(''))
    expect(api.writes).toHaveLength(2)
    expect(api.writes[1]!.body.threadId).toBe(api.writes[0]!.body.threadId)
  })

  it('keeps an unsent draft with its point', async () => {
    const user = userEvent.setup()
    renderApp(DIAGRAM_URL, server())
    const box = () => screen.getByRole('textbox', { name: 'Kommentar zu diesem Punkt' })
    await user.click(await screen.findByRole('button', { name: 'PricingService' }, LAYOUT_TIMEOUT))
    await write(user, box(), 'Entwurf')
    await user.click(screen.getByRole('button', { name: 'reset()' }))
    expect(box()).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'PricingService' }))
    expect(box()).toHaveValue('Entwurf')

    act(() => useUiStore.getState().setRightCollapsed(true))
    expect(screen.queryByRole('textbox', { name: 'Kommentar zu diesem Punkt' })).not.toBeInTheDocument()
    act(() => useUiStore.getState().setRightCollapsed(false))
    expect(box()).toHaveValue('Entwurf')
  })

  it('hands the whole proposal back with a decision and a note', async () => {
    const user = userEvent.setup()
    const api = server()
    renderApp(DIAGRAM_URL, api)
    await write(user, await screen.findByRole('textbox', { name: /Notiz zur Entscheidung/ }), 'Noch einmal')
    await user.click(screen.getByRole('button', { name: 'Überarbeitung anfordern' }))
    await waitFor(() => expect(api.writes).toHaveLength(1))
    expect(api.writes[0]).toMatchObject({
      path: 'reviews',
      body: { proposalRevision: 2, decision: 'changes_requested', note: 'Noch einmal' },
    })
  })

  it('closes the review when an agent records a decision from chat', async () => {
    const api = server()
    renderApp(`/projects/${PROJECT_ID}/proposals?proposal=${encodeURIComponent(PROPOSAL_ID)}`, api)
    const item = await screen.findByTestId('proposal-item')
    expect(within(item).getByTestId('review-status')).toHaveAttribute('data-status', 'pending')
    await screen.findByRole('button', { name: 'Akzeptieren' })

    api.update(
      feedbackOf({
        reviewStatus: 'accepted',
        reviews: [{
          reviewId: '00000000-0000-4000-8000-0000000000aa', number: 1, proposalRevision: 2, decision: 'accepted',
          note: 'Ja, bau das', runId: 'run-one', agentId: 'root-agent', createdAt: '2026-08-04T09:30:00Z',
        }],
      }),
    )
    expect(await screen.findByText(/Im Chat entschieden, eingetragen von root-agent/, undefined, { timeout: 4500 })).toBeInTheDocument()
    expect(screen.getByText('Ja, bau das')).toBeInTheDocument()
    await waitFor(() =>
      expect(within(screen.getByTestId('proposal-item')).getByTestId('review-status')).toHaveAttribute('data-status', 'accepted'),
    )
  }, 10_000)
})
