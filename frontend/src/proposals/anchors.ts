import type {
  ArchitectureResponse,
  ClassDiagram,
  ClassRelation,
  FeedbackAnchor,
  FeedbackThread,
  Proposal,
} from '@/api/types'

import { attributeSignature, methodSignature } from './signatures'

export const PROPOSAL_ANCHOR: FeedbackAnchor = { type: 'proposal' }

/** Collision-free key of an anchor; IDs are opaque and may contain separators. */
export function anchorKey(anchor: FeedbackAnchor): string {
  switch (anchor.type) {
    case 'proposal':
      return 'proposal'
    case 'component':
    case 'relationship':
      return JSON.stringify([anchor.type, anchor.id])
    case 'diagram':
      return JSON.stringify([anchor.type, anchor.diagramId])
    case 'class':
      return JSON.stringify([anchor.type, anchor.diagramId, anchor.classId])
    case 'member':
      return JSON.stringify([anchor.type, anchor.diagramId, anchor.classId, anchor.memberId])
    case 'relation':
      return JSON.stringify([anchor.type, anchor.diagramId, anchor.relationId])
  }
}

/** Unresolved threads per anchor: the number shown next to a point. */
export function openThreadCounts(threads: readonly FeedbackThread[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const thread of threads) {
    if (thread.status === 'resolved') continue
    const key = anchorKey(thread.anchor)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export interface AnchorTarget {
  /** Reported words for the point; the ID where nothing better was reported. */
  label: string
  description?: string | undefined
  previous?: string | undefined
}

/** What an anchor points at in the current revision. */
export function describeAnchor(
  anchor: FeedbackAnchor,
  proposal: Proposal,
  architecture: Pick<ArchitectureResponse, 'components' | 'relationships'> | undefined,
): AnchorTarget {
  if (anchor.type === 'proposal') return { label: proposal.title }
  if (anchor.type === 'component') {
    const added = proposal.operations.find(
      (one) => one.op === 'component.add' && one.component.componentId === anchor.id,
    )
    const found =
      added?.op === 'component.add'
        ? added.component
        : architecture?.components.find((one) => one.componentId === anchor.id)
    return { label: found?.name ?? anchor.id, description: annotationNote(anchor, proposal) ?? found?.description }
  }
  if (anchor.type === 'relationship') {
    return { label: relationshipLabel(anchor.id, proposal, architecture), description: annotationNote(anchor, proposal) }
  }
  const diagram = proposal.diagrams.find((one) => one.diagramId === anchor.diagramId)
  if (anchor.type === 'diagram')
    return { label: diagram?.title ?? anchor.diagramId, description: diagram?.description }
  if (anchor.type === 'relation') {
    const relation = diagram?.relations.find((one) => one.relationId === anchor.relationId)
    return {
      label: diagram && relation ? relationLabel(relation, diagram) : anchor.relationId,
      description: relation?.description,
    }
  }
  const owner = diagram?.classes.find((one) => one.classId === anchor.classId)
  if (anchor.type === 'class') return { label: owner?.name ?? anchor.classId, description: owner?.description }
  const attribute = owner?.attributes.find((one) => one.memberId === anchor.memberId)
  const method = owner?.methods.find((one) => one.memberId === anchor.memberId)
  const signature = attribute ? attributeSignature(attribute) : method ? methodSignature(method) : anchor.memberId
  return {
    label: `${owner?.name ?? anchor.classId} · ${signature}`,
    description: (attribute ?? method)?.description,
    previous: (attribute ?? method)?.previous,
  }
}

/** The agent's own reasoning about a component or relationship. */
export function annotationNote(anchor: { type: 'component' | 'relationship'; id: string }, proposal: Proposal): string | undefined {
  const notes = proposal.annotations
    .filter((one) => one.target.type === anchor.type && one.target.id === anchor.id)
    .map((one) => one.note)
  return notes.length > 0 ? notes.join('\n') : undefined
}

export function relationLabel(relation: ClassRelation, diagram: ClassDiagram): string {
  const name = (id: string) => diagram.classes.find((one) => one.classId === id)?.name ?? id
  return `${name(relation.sourceClassId)} → ${name(relation.targetClassId)}`
}

export function relationshipLabel(
  id: string,
  proposal: Proposal,
  architecture: Pick<ArchitectureResponse, 'components' | 'relationships'> | undefined,
): string {
  const added = proposal.operations.find(
    (one) => one.op === 'relationship.add' && one.relationship.relationshipId === id,
  )
  const relationship =
    added?.op === 'relationship.add'
      ? added.relationship
      : architecture?.relationships.find((one) => one.relationshipId === id)
  if (!relationship) return id
  const name = (componentId: string) =>
    describeAnchor({ type: 'component', id: componentId }, proposal, architecture).label
  return `${name(relationship.sourceComponentId)} → ${name(relationship.targetComponentId)}`
}
