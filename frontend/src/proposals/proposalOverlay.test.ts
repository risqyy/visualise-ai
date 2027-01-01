import { describe, expect, it } from 'vitest'

import type { ArchitectureResponse, ProposalOperation } from '@/api/types'
import { component } from '@/test/fixtures'

import { proposalResponse } from './fixtures'
import { affectedExcerpt, proposalArchitecture } from './proposalOverlay'

const node = (componentId: string, parentComponentId: string | null = null) =>
  component({ componentId, name: componentId, parentComponentId })

const architecture = {
  components: [node('shop'), node('orders', 'shop'), node('stock', 'shop'), node('mail')],
  relationships: [],
} as unknown as ArchitectureResponse

const operations: ProposalOperation[] = [
  { op: 'component.add', component: { componentId: 'archive', name: 'Archive', kind: 'datastore', parentComponentId: 'shop' } },
  { op: 'relationship.add', relationship: { relationshipId: 'r', sourceComponentId: 'orders', targetComponentId: 'archive', kind: 'data' } },
  { op: 'component.remove', componentId: 'gone' },
]
const response = {
  ...proposalResponse,
  proposal: { ...proposalResponse.proposal, operations },
  conflicts: [{ pointer: '/operations/2/componentId', code: 'element_not_found' as const, message: 'gone' }],
}

describe('proposalArchitecture', () => {
  it('keeps the applied model as reported and draws changes only as an overlay', () => {
    const model = proposalArchitecture(architecture, response)
    expect(model.components).toBe(architecture.components)
    expect(model.relationships).toBe(architecture.relationships)
    expect(model.overlay?.extraComponents.map((one) => one.component.componentId)).toEqual(['archive'])
  })

  it('does not draw an operation that no longer fits the model', () => {
    expect(proposalArchitecture(architecture, response).overlay?.components.has('gone')).toBe(false)
  })
})

describe('affectedExcerpt', () => {
  it('shows touched elements with their containers and leaves the rest out', () => {
    const excerpt = affectedExcerpt(proposalArchitecture(architecture, response))
    expect(excerpt.components.map((one) => one.componentId)).toEqual(['shop', 'orders'])
  })

  it('shows everything when a proposal changes no architecture', () => {
    const model = proposalArchitecture(architecture, proposalResponse)
    expect(affectedExcerpt(model)).toBe(model)
  })
})
