import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

import { connectMcp, writeIdentity } from '../src/mcp.js'

const PROPOSAL = 'split/orders'

/** One proposal with architecture changes and a class diagram. */
function proposal(cacheType: string) {
  return {
    proposalId: PROPOSAL,
    title: 'Split order storage',
    summary: 'Move the **archive** out of the operational database.',
    operations: [
      { op: 'component.add', component: { componentId: 'archive', name: 'Order Archive', kind: 'datastore', parentComponentId: null } },
      { op: 'relationship.add', relationship: { relationshipId: 'archives', sourceComponentId: 'orders', targetComponentId: 'archive', kind: 'data' } },
    ],
    annotations: [],
    diagrams: [{
      diagramId: 'storage', title: 'Storage classes', kind: 'class',
      classes: [
        { classId: 'store', name: 'OrderStore', kind: 'interface', change: 'add', attributes: [], methods: [{ memberId: 'find', name: 'find', returns: 'Order', visibility: 'public' }] },
        { classId: 'cached', name: 'CachedOrderStore', kind: 'class', change: 'add', attributes: [{ memberId: 'cache', name: 'cache', type: cacheType, visibility: 'private', change: 'add' }], methods: [] },
      ],
      relations: [{ relationId: 'is', sourceClassId: 'cached', targetClassId: 'store', kind: 'realization', change: 'add' }],
    }],
  }
}

test('33 · a proposal is discussed point by point with the agent while the model stays untouched', async ({ page }) => {
  const mcp = await connectMcp()
  try {
    const project = `proposals-${randomUUID().slice(0, 8)}`
    const other = `${project}-other`
    const run = 'proposal-run', root = 'proposal-root'
    const read = { contractVersion: '2.0.0', projectId: project }
    const architecture = async () => {
      const response = await page.request.get(`/api/v1/projects/${project}/architecture`)
      const { components, relationships } = await response.json() as Record<string, unknown>
      return { components, relationships }
    }
    for (const projectId of [project, other]) {
      await mcp.call('visualise_context_open', { ...writeIdentity(projectId, run, root), role: 'orchestrator', displayName: root, assignedTask: 'Propose a change' })
      await mcp.call('visualise_model_mutate', { ...writeIdentity(projectId, run, root), expectedModelRevision: 0, operations: [
        { op: 'component.add', component: { componentId: 'orders', name: 'Orders', kind: 'service', parentComponentId: null } },
        { op: 'component.add', component: { componentId: 'web', name: 'Web Shop', kind: 'ui', parentComponentId: null } },
        { op: 'relationship.add', relationship: { relationshipId: 'web-orders', sourceComponentId: 'web', targetComponentId: 'orders', kind: 'http' } },
      ] })
    }
    const before = await architecture()
    await mcp.call('visualise_proposal_put', { ...writeIdentity(project, run, root), expectedModelRevision: 1, expectedProposalRevision: 0, proposal: proposal('Map') })

    await page.goto(`/projects/${project}/proposals`)
    await expect(page.getByTestId('proposal-operation')).toHaveCount(2)
    await page.getByRole('button', { name: 'Storage classes' }).click()
    const diagram = page.getByTestId('class-diagram')
    await expect(diagram.getByTestId('diagram-class')).toHaveCount(2)

    await diagram.getByRole('button', { name: '- cache: Map, neu' }).click()
    await expect(page.getByTestId('comment-target')).toContainText('CachedOrderStore · - cache: Map')
    await page.getByRole('textbox', { name: 'Kommentar zu diesem Punkt' }).fill('Please bound this cache.')
    await page.getByRole('button', { name: 'Kommentieren', exact: true }).click()
    await expect(page.getByTestId('feedback-thread')).toHaveAttribute('data-status', 'open')

    // The agent is already waiting when the user hands the proposal back.
    const waiting = mcp.call('visualise_proposal_feedback_read', { ...read, proposalId: PROPOSAL, afterReview: 0, waitSeconds: 30 })
    await page.getByRole('button', { name: 'Überarbeitung anfordern' }).click()
    const feedback = await waiting as { reviewStatus: string; items: { threadId: string; anchor: unknown; messages: { body: string }[] }[] }
    expect(feedback.reviewStatus).toBe('changes_requested')
    expect(feedback.items).toHaveLength(1)
    const thread = feedback.items[0]!
    expect(thread.anchor).toEqual({ type: 'member', diagramId: 'storage', classId: 'cached', memberId: 'cache' })
    expect(thread.messages[0]?.body).toBe('Please bound this cache.')

    await mcp.call('visualise_proposal_put', { ...writeIdentity(project, run, root), expectedModelRevision: 1, expectedProposalRevision: 1, proposal: proposal('BoundedMap') })
    await mcp.call('visualise_proposal_feedback_reply', { ...read, runId: run, agentId: root, proposalId: PROPOSAL, threadId: thread.threadId, messageId: randomUUID(), body: 'Bounded to 1000 entries.', addressed: true })

    // No reload: the revision arrives live, the answer with the next poll.
    await expect(diagram.getByRole('button', { name: /^- cache: BoundedMap, neu/ })).toBeVisible()
    await expect(page.getByTestId('feedback-thread')).toContainText('Bounded to 1000 entries.')
    await page.getByRole('button', { name: 'Erledigt' }).click()
    await page.getByRole('button', { name: 'Akzeptieren' }).click()
    await expect(page.getByTestId('proposal-item').getByTestId('review-status')).toHaveAttribute('data-status', 'accepted')

    // The user changes their mind in chat: the agent records it and the page follows without a reload.
    await mcp.call('visualise_proposal_decide', { ...read, runId: run, agentId: root, proposalId: PROPOSAL, proposalRevision: 2, reviewId: randomUUID(), decision: 'rejected', note: 'Doch nicht, lass es.' })
    await expect(page.getByTestId('proposal-item').getByTestId('review-status')).toHaveAttribute('data-status', 'rejected')
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click()
    await expect(page.getByText(`Im Chat entschieden, eingetragen von ${root}`)).toBeVisible()
    await expect(page.getByText('Doch nicht, lass es.')).toBeVisible()

    await page.getByRole('button', { name: 'Architektur', exact: true }).click()
    // The count covers the applied model only; the proposed component is drawn over it.
    await expect(page.getByTestId('architecture-canvas')).toHaveAttribute('data-node-count', '2')
    await expect(page.getByTestId('architecture-canvas')).toContainText('Order Archive')
    expect(await architecture()).toEqual(before)

    // Orders uses the new archive, and the web shop uses orders.
    await page.getByRole('button', { name: 'Auswirkungen', exact: true }).click()
    await expect(page.getByTestId('impact-step')).toHaveCount(2)
    await expect(page.getByTestId('impact-step').nth(1)).toContainText('Web Shop')

    await page.getByRole('combobox', { name: 'Projekt wechseln' }).selectOption(other)
    await expect(page.getByText('Noch keine Vorschläge')).toBeVisible()
  } finally {
    await mcp.close()
  }
})
