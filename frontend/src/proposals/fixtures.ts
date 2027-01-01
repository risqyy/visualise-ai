import type { ProposalFeedback, ProposalResponse } from '@/api/types'
import { PROJECT_ID, RUN_ID } from '@/test/fixtures'

/** Contract-shaped proposal for tests; never used by application code. */
export const PROPOSAL_ID = 'pricing/strategies'

export const proposalResponse: ProposalResponse = {
  projectId: PROJECT_ID,
  modelRevision: 3,
  projectPosition: 42,
  proposalRevision: 2,
  baseModelRevision: 3,
  runId: RUN_ID,
  agentId: 'orchestrator-root',
  reportedAt: '2026-08-04T09:10:00Z',
  reviewStatus: 'pending',
  openThreadCount: 0,
  conflicts: [],
  proposal: {
    proposalId: PROPOSAL_ID,
    title: 'Pricing strategies',
    summary: 'Replaces the **switch statement**.',
    operations: [],
    annotations: [],
    diagrams: [
      {
        diagramId: 'classes',
        title: 'Pricing classes',
        kind: 'class',
        classes: [
          {
            classId: 'service',
            name: 'PricingService',
            kind: 'class',
            attributes: [{ memberId: 'cache', name: 'cache', type: 'Map', visibility: 'private', change: 'add' }],
            methods: [
              { memberId: 'price', name: 'price', parameters: [{ name: 'cart', type: 'Cart' }], returns: 'Money', visibility: 'public', change: 'modify', previous: 'price(): int' },
              { memberId: 'reset', name: 'reset' },
            ],
          },
          { classId: 'strategy', name: 'Strategy', kind: 'interface', attributes: [], methods: [] },
          { classId: 'flat', name: 'FlatStrategy', kind: 'class', change: 'add', attributes: [], methods: [] },
        ],
        relations: [
          { relationId: 'uses', sourceClassId: 'service', targetClassId: 'strategy', kind: 'aggregation', targetMultiplicity: '1..*' },
          { relationId: 'is', sourceClassId: 'flat', targetClassId: 'strategy', kind: 'realization', change: 'add' },
        ],
      },
    ],
  },
}

export function feedbackOf(overrides: Partial<ProposalFeedback> = {}): ProposalFeedback {
  return {
    projectId: PROJECT_ID,
    proposalId: PROPOSAL_ID,
    proposalRevision: 2,
    feedbackRevision: 0,
    reviewStatus: 'pending',
    reviews: [],
    threads: [],
    ...overrides,
  }
}
