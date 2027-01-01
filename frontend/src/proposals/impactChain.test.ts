import { describe, expect, it } from 'vitest'

import type { ArchitectureResponse, ClassDiagram, ProposalOperation } from '@/api/types'
import { component } from '@/test/fixtures'

import { proposalResponse } from './fixtures'
import { chainTo, impactChain } from './impactChain'
import { proposalArchitecture } from './proposalOverlay'

const node = (componentId: string, parentComponentId: string | null = null) =>
  component({ componentId, name: componentId, parentComponentId })
const uses = (sourceComponentId: string, targetComponentId: string) => ({
  relationshipId: `${sourceComponentId}-${targetComponentId}`, sourceComponentId, targetComponentId, kind: 'http' as const,
})

const chain = (
  components: ReturnType<typeof node>[],
  relationships: ReturnType<typeof uses>[],
  operations: ProposalOperation[],
  diagrams: ClassDiagram[] = [],
  conflicts: typeof proposalResponse.conflicts = [],
) =>
  impactChain(
    proposalArchitecture({ components, relationships } as unknown as ArchitectureResponse, {
      ...proposalResponse, conflicts, proposal: { ...proposalResponse.proposal, operations },
    }),
    diagrams,
  )
const ids = (steps: ReturnType<typeof chain>) => steps.map((step) => step.map((one) => one.component.componentId))
const change = (componentId: string): ProposalOperation => ({ op: 'component.update', componentId, set: { name: 'x' } })

describe('impactChain', () => {
  it('follows users of a change over several steps, not what the change itself uses', () => {
    const steps = chain(
      [node('web'), node('api'), node('db'), node('disk')],
      [uses('web', 'api'), uses('api', 'db'), uses('db', 'disk')],
      [change('db')],
    )
    expect(ids(steps)).toEqual([['db'], ['api'], ['web']])
    expect(steps[1]?.[0]?.links).toEqual([{ from: 'db', relationship: uses('api', 'db') }])
  })

  it('ends in a cycle and lists each component once at its shortest distance', () => {
    const steps = chain(
      [node('a'), node('b'), node('c')],
      [uses('b', 'a'), uses('c', 'b'), uses('c', 'a'), uses('a', 'c')],
      [change('a')],
    )
    expect(ids(steps)).toEqual([['a'], ['b', 'c']])
  })

  it('treats using a container as using what is inside', () => {
    expect(ids(chain([node('shop'), node('orders', 'shop'), node('web')], [uses('web', 'shop')], [change('orders')]))).toEqual([['orders'], ['web']])
  })

  it('starts at the user of a changed relationship and at components with changed classes', () => {
    const steps = chain(
      [node('a'), node('b'), node('c')],
      [],
      [{ op: 'relationship.add', relationship: uses('a', 'b') }],
      [{ ...proposalResponse.proposal.diagrams[0]!, classes: [{ classId: 'k', name: 'K', kind: 'class', change: 'modify', componentId: 'c', attributes: [], methods: [] }] }],
    )
    expect(steps.map((step) => step.map((one) => [one.component.componentId, one.cause]))).toEqual([[['a', 'relationship'], ['c', 'classes']]])
  })

  it('leaves out operations that no longer fit the model', () => {
    expect(chain([node('a')], [], [change('a')], [], [{ pointer: '/operations/0', code: 'element_not_found', message: '' }])).toEqual([])
  })
})

describe('chainTo', () => {
  it('keeps only the ways that lead to the component', () => {
    const steps = chain(
      [node('db'), node('api'), node('job'), node('web')],
      [uses('api', 'db'), uses('job', 'db'), uses('web', 'api')],
      [change('db')],
    )
    expect([...chainTo(steps, 'web')]).toEqual(['web', 'api', 'db'])
  })
})
