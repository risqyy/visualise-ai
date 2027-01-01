import type { FeedbackAnchor } from '@/api/types'

export type Section =
  | { type: 'overview' }
  | { type: 'architecture' }
  | { type: 'impact' }
  | { type: 'diagram'; diagramId: string }

/** The section on which a point can be seen. */
export function sectionOfAnchor(anchor: FeedbackAnchor): Section {
  switch (anchor.type) {
    case 'proposal':
      return { type: 'overview' }
    case 'component':
    case 'relationship':
      return { type: 'architecture' }
    default:
      return { type: 'diagram', diagramId: anchor.diagramId }
  }
}

/** What a comment is about when nothing more specific was picked. */
export function defaultAnchor(section: Section): FeedbackAnchor {
  return section.type === 'diagram'
    ? { type: 'diagram', diagramId: section.diagramId }
    : { type: 'proposal' }
}

export function sameSection(a: Section, b: Section): boolean {
  return a.type === b.type && (a.type !== 'diagram' || b.type !== 'diagram' || a.diagramId === b.diagramId)
}
