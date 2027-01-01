import type { ArchitectureResponse, ChangeOperation, ProposalOperation, ProposalResponse } from '@/api/types'
import { ancestorIds, initialCollapsedIds } from '@/canvas/collapse'
import {
  EMPTY_WORK_STATE_COUNTS,
  type ChangeOverlay,
  type ChangeOverlayModel,
  type OverlayPresence,
} from '@/canvas/changeOverlays'
import { projectArchitecture, type ArchitectureModel } from '@/canvas/graphProjection'

/** Operations the current model no longer allows, by index. */
export function conflictingOperations(conflicts: ProposalResponse['conflicts']): ReadonlySet<number> {
  return new Set(
    conflicts.flatMap(({ pointer }) => {
      const match = /^\/operations\/(\d+)(?:\/|$)/.exec(pointer)
      return match ? [Number(match[1])] : []
    }),
  )
}

export function operationTarget(operation: ProposalOperation): {
  targetKind: 'component' | 'relationship'
  targetId: string
  operation: ChangeOperation
} {
  switch (operation.op) {
    case 'component.add':
      return { targetKind: 'component', targetId: operation.component.componentId, operation: 'add' }
    case 'component.update':
      return { targetKind: 'component', targetId: operation.componentId, operation: 'modify' }
    case 'component.remove':
      return { targetKind: 'component', targetId: operation.componentId, operation: 'remove' }
    case 'relationship.add':
      return { targetKind: 'relationship', targetId: operation.relationship.relationshipId, operation: 'add' }
    case 'relationship.update':
      return { targetKind: 'relationship', targetId: operation.relationshipId, operation: 'modify' }
    case 'relationship.remove':
      return { targetKind: 'relationship', targetId: operation.relationshipId, operation: 'remove' }
  }
}

/**
 * The applied model with the proposal drawn over it. `components` and
 * `relationships` stay the applied ones: additions live only in the overlay,
 * and an operation that no longer fits the model is listed, not drawn.
 */
export function proposalArchitecture(
  architecture: ArchitectureResponse,
  response: ProposalResponse,
): ArchitectureModel {
  const components = new Map<string, ChangeOverlay>()
  const relationships = new Map<string, ChangeOverlay>()
  const extraComponents: ChangeOverlayModel['extraComponents'] = []
  const extraRelationships: ChangeOverlayModel['extraRelationships'] = []
  const skipped = conflictingOperations(response.conflicts)

  response.proposal.operations.forEach((operation, index) => {
    if (skipped.has(index)) return
    const target = operationTarget(operation)
    const overlay = (presence: OverlayPresence, descriptor: ChangeOverlay['descriptor']): ChangeOverlay => ({
      ...target,
      state: 'planned',
      presence,
      contributions: [
        {
          source: 'planned_change',
          agentId: response.agentId,
          runId: response.runId,
          operation: target.operation,
          at: response.reportedAt,
          position: response.projectPosition,
          reference: response.proposal.proposalId,
          workStepTitle: null,
        },
      ],
      agentIds: [response.agentId],
      descriptor,
    })
    if (operation.op === 'component.add') {
      extraComponents.push({ component: operation.component, overlay: overlay('proposal', operation.component) })
    } else if (operation.op === 'relationship.add') {
      extraRelationships.push({
        relationship: operation.relationship,
        overlay: overlay('proposal', operation.relationship),
      })
    } else {
      const overlays = target.targetKind === 'component' ? components : relationships
      overlays.set(target.targetId, overlay('applied', null))
    }
  })

  const planned = components.size + relationships.size + extraComponents.length + extraRelationships.length
  return {
    components: architecture.components,
    relationships: architecture.relationships,
    overlay: {
      components,
      relationships,
      extraComponents,
      extraRelationships,
      counts: { ...EMPTY_WORK_STATE_COUNTS, planned },
      total: planned,
    },
  }
}

/**
 * The part of the architecture a proposal is about: every touched element, its
 * direct neighbours and the containers around them.
 */
export function affectedExcerpt(model: ArchitectureModel): ArchitectureModel {
  const overlay = model.overlay
  if (!overlay || overlay.total === 0) return model
  const added = overlay.extraRelationships.map((one) => one.relationship)
  const touched = new Set([
    ...overlay.components.keys(),
    ...overlay.extraComponents.map((one) => one.component.componentId),
    ...[...added, ...model.relationships.filter((one) => overlay.relationships.has(one.relationshipId))].flatMap(
      (one) => [one.sourceComponentId, one.targetComponentId],
    ),
  ])
  const relationships = model.relationships.filter(
    (one) => touched.has(one.sourceComponentId) || touched.has(one.targetComponentId),
  )
  const visible = new Set([
    ...touched,
    ...relationships.flatMap((one) => [one.sourceComponentId, one.targetComponentId]),
  ])
  const { nodes } = projectArchitecture(model)
  for (const id of [...visible]) for (const ancestor of ancestorIds(nodes, id)) visible.add(ancestor)
  return { components: model.components.filter((one) => visible.has(one.componentId)), relationships, overlay }
}

/** Deep containers start collapsed, except those that hide a proposed change. */
export function proposalCollapsedIds(model: ArchitectureModel): string[] {
  const { nodes } = projectArchitecture(model)
  const overlay = model.overlay
  const relationships = [
    ...(overlay?.extraRelationships ?? []).map((one) => one.relationship),
    ...model.relationships.filter((one) => overlay?.relationships.has(one.relationshipId)),
  ]
  const open = new Set(
    [
      ...(overlay?.components.keys() ?? []),
      ...(overlay?.extraComponents ?? []).map((one) => one.component.componentId),
      ...relationships.flatMap((one) => [one.sourceComponentId, one.targetComponentId]),
    ].flatMap((id) => ancestorIds(nodes, id)),
  )
  return initialCollapsedIds(nodes).filter((id) => !open.has(id))
}
