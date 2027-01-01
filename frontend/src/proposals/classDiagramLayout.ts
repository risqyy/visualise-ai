import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api'

import type { ClassDiagram, ClassRelation, DiagramClass } from '@/api/types'
import { getElk, type LayoutPoint } from '@/canvas/elkLayout'

import { attributeSignature, methodSignature } from './signatures'

/** Row geometry in flow pixels; the node component draws exactly these heights. */
export const CLASS_HEADER_HEIGHT = 56
export const MEMBER_ROW_HEIGHT = 24
export const COMPARTMENT_PADDING = 4
export const RELATION_LABEL_HEIGHT = 24

const MIN_WIDTH = 220
const MAX_WIDTH = 520
/** Advance of the 12 px monospace face, rounded up so text never overflows. */
const CHARACTER_WIDTH = 7.4
/** Change mark, paddings and the comment count next to a member. */
const ROW_CHROME = 68

export interface PlacedClass {
  x: number
  y: number
  width: number
  height: number
}

export interface PlacedRelation {
  /** From the source class to the target class. */
  points: LayoutPoint[]
  label: PlacedClass
  sourceMultiplicity: LayoutPoint | null
  targetMultiplicity: LayoutPoint | null
}

export interface ClassDiagramLayout {
  classes: Record<string, PlacedClass>
  relations: Record<string, PlacedRelation>
}

export function classSize(one: DiagramClass): { width: number; height: number } {
  const longest = Math.max(
    one.name.length,
    (one.package ?? '').length,
    ...one.attributes.map((member) => attributeSignature(member).length),
    ...one.methods.map((member) => methodSignature(member).length),
  )
  const compartment = (rows: number) => rows * MEMBER_ROW_HEIGHT + 2 * COMPARTMENT_PADDING + 1
  return {
    width: Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * CHARACTER_WIDTH + ROW_CHROME))),
    height: CLASS_HEADER_HEIGHT + compartment(one.attributes.length) + compartment(one.methods.length),
  }
}

/** Generalisations are laid out upwards: the parent belongs above its children. */
const pointsUp = (relation: ClassRelation) =>
  relation.kind === 'inheritance' || relation.kind === 'realization'

const textWidth = (text: string) => Math.ceil(text.length * CHARACTER_WIDTH)

/**
 * Lays a class diagram out. Everything is sorted by ID first, so one reported
 * diagram always yields one picture.
 */
export async function layoutClassDiagram(
  diagram: ClassDiagram,
  labelOf: (relation: ClassRelation) => string,
): Promise<ClassDiagramLayout> {
  const byId = <T,>(items: readonly T[], id: (item: T) => string) =>
    [...items].sort((a, b) => (id(a) < id(b) ? -1 : 1))
  const relations = byId(diagram.relations, (one) => one.relationId)
  const classes = byId(diagram.classes, (one) => one.classId)
  // ELK ids are positional: reported IDs of classes and relations may coincide.
  const nodeId = new Map(classes.map((one, index) => [one.classId, `n${index}`]))

  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.randomSeed': '1',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
      'elk.spacing.nodeNode': '56',
      'elk.spacing.edgeNode': '28',
      'elk.spacing.edgeEdge': '20',
      'elk.spacing.edgeLabel': '6',
      'elk.layered.spacing.nodeNodeBetweenLayers': '56',
      'elk.layered.spacing.edgeNodeBetweenLayers': '28',
    },
    children: classes.map((one) => ({ id: nodeId.get(one.classId) ?? '', ...classSize(one) })),
    edges: relations.map((relation, index): ElkExtendedEdge => {
      const up = pointsUp(relation)
      const source = nodeId.get(relation.sourceClassId) ?? ''
      const target = nodeId.get(relation.targetClassId) ?? ''
      const multiplicity = (id: string, text: string | undefined, placement: 'HEAD' | 'TAIL') =>
        text === undefined
          ? []
          : [{ id: `e${index}${id}`, text, width: textWidth(text), height: 16, layoutOptions: { 'elk.edgeLabels.placement': placement } }]
      return {
        id: `e${index}`,
        sources: [up ? target : source],
        targets: [up ? source : target],
        labels: [
          {
            id: `e${index}label`,
            text: labelOf(relation),
            width: textWidth(labelOf(relation)) + 16,
            height: RELATION_LABEL_HEIGHT,
            layoutOptions: { 'elk.edgeLabels.placement': 'CENTER' },
          },
          ...multiplicity('source', relation.sourceMultiplicity, up ? 'HEAD' : 'TAIL'),
          ...multiplicity('target', relation.targetMultiplicity, up ? 'TAIL' : 'HEAD'),
        ],
      }
    }),
  }

  const placed = await (await getElk()).layout(graph)
  const result: ClassDiagramLayout = { classes: {}, relations: {} }
  classes.forEach((one, index) => {
    const node = placed.children?.[index]
    result.classes[one.classId] = { x: node?.x ?? 0, y: node?.y ?? 0, ...classSize(one) }
  })
  relations.forEach((relation, index) => {
    const edge = placed.edges?.[index] as ElkExtendedEdge | undefined
    const section = edge?.sections?.[0]
    if (!edge || !section) return
    const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
    if (pointsUp(relation)) points.reverse()
    const label = (id: string) => edge.labels?.find((one) => one.id === `e${index}${id}`)
    const corner = (id: string) => {
      const found = label(id)
      return found ? { x: found.x ?? 0, y: found.y ?? 0 } : null
    }
    const centre = label('label')
    result.relations[relation.relationId] = {
      points,
      label: { x: centre?.x ?? 0, y: centre?.y ?? 0, width: centre?.width ?? 0, height: RELATION_LABEL_HEIGHT },
      sourceMultiplicity: corner('source'),
      targetMultiplicity: corner('target'),
    }
  })
  return result
}
