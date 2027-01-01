import type { ArchitectureResponse, ChangeOperation, ClassDiagram, ComponentId } from '@/api/types'
import type { ArchitectureModel } from '@/canvas/graphProjection'

/** The fields applied and merely proposed elements have in common. */
type ImpactComponent = Pick<ArchitectureResponse['components'][number], 'componentId' | 'name' | 'parentComponentId'>
type ImpactRelationship = Pick<
  ArchitectureResponse['relationships'][number],
  'relationshipId' | 'sourceComponentId' | 'targetComponentId'
> & { label?: string }

/** Why a component starts a chain. */
export type ImpactCause = ChangeOperation | 'relationship' | 'classes'

export interface ImpactLink {
  /** The affected component this one uses. */
  from: ComponentId
  relationship: ImpactRelationship
}

export interface ImpactItem {
  component: ImpactComponent
  /** Only on the first step: what the proposal changes here. */
  cause?: ImpactCause
  /** Only on later steps: the uses through which the change arrives. */
  links: ImpactLink[]
}

/**
 * What a proposal may affect, step by step. The first step is what it changes
 * itself; every further step uses something of the step before.
 *
 * A relationship runs from the user to the used, so impact travels against it.
 * Using a container counts as using everything inside. Each component appears
 * once, at its shortest distance, which also ends cycles.
 */
export function impactChain(model: ArchitectureModel, diagrams: readonly ClassDiagram[]): ImpactItem[][] {
  const overlay = model.overlay
  const components = new Map<ComponentId, ImpactComponent>(
    [...model.components, ...(overlay?.extraComponents ?? []).map((one) => one.component)].map((one) => [one.componentId, one]),
  )
  const relationships: ImpactRelationship[] = [...model.relationships, ...(overlay?.extraRelationships ?? []).map((one) => one.relationship)]

  const causes = new Map<ComponentId, ImpactCause>()
  const addCause = (id: ComponentId, cause: ImpactCause) => {
    if (components.has(id) && !causes.has(id)) causes.set(id, cause)
  }
  overlay?.extraComponents.forEach((one) => addCause(one.component.componentId, 'add'))
  overlay?.components.forEach((one, id) => addCause(id, one.operation ?? 'modify'))
  const changedRelationships = new Set([
    ...(overlay?.relationships.keys() ?? []),
    ...(overlay?.extraRelationships ?? []).map((one) => one.relationship.relationshipId),
  ])
  relationships
    .filter((one) => changedRelationships.has(one.relationshipId))
    .forEach((one) => addCause(one.sourceComponentId, 'relationship'))
  diagrams
    .flatMap((diagram) => diagram.classes)
    .forEach((one) => {
      if (one.componentId && one.change && one.change !== 'unchanged') addCause(one.componentId, 'classes')
    })

  const usersOf = new Map<ComponentId, ImpactRelationship[]>()
  for (const one of relationships) {
    usersOf.set(one.targetComponentId, [...(usersOf.get(one.targetComponentId) ?? []), one])
  }
  const withContainers = (id: ComponentId) => {
    const ids = new Set<ComponentId>()
    for (let next: ComponentId | null | undefined = id; next && !ids.has(next); next = components.get(next)?.parentComponentId) ids.add(next)
    return ids
  }

  const steps: ImpactItem[][] = []
  const seen = new Set(causes.keys())
  let current: ImpactItem[] = [...components.values()].flatMap((component) => {
    const cause = causes.get(component.componentId)
    return cause ? [{ component, cause, links: [] }] : []
  })
  while (current.length > 0) {
    steps.push(current)
    const next = new Map<ComponentId, ImpactItem>()
    for (const { component } of current) {
      const from = component.componentId
      const used = withContainers(from)
      for (const relationship of [...used].flatMap((id) => usersOf.get(id) ?? [])) {
        const user = components.get(relationship.sourceComponentId)
        // A container using its own content is not a step outwards.
        if (!user || seen.has(user.componentId) || used.has(user.componentId)) continue
        const item: ImpactItem = next.get(user.componentId) ?? { component: user, links: [] }
        item.links.push({ from, relationship })
        next.set(user.componentId, item)
      }
    }
    next.forEach((_, id) => seen.add(id))
    current = [...next.values()]
  }
  return steps
}

/** Every component on the ways from the change to one affected component. */
export function chainTo(steps: readonly ImpactItem[][], id: ComponentId): ReadonlySet<ComponentId> {
  const items = new Map(steps.flat().map((one) => [one.component.componentId, one]))
  const chain = new Set<ComponentId>()
  const visit = (next: ComponentId) => {
    if (chain.has(next) || !items.has(next)) return
    chain.add(next)
    items.get(next)?.links.forEach((link) => visit(link.from))
  }
  visit(id)
  return chain
}
