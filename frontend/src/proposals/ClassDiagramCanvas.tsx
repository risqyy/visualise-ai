import {
  Background,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useReactFlow,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react'
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react'
import { createContext, useContext, useEffect, useId, useMemo, useState, type FocusEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import '@xyflow/react/dist/style.css'

import type { ClassAttribute, ClassDiagram, ClassMethod, ClassRelation, DiagramClass, FeedbackAnchor, ProposedChange } from '@/api/types'
import { roundedPolylinePath } from '@/canvas/edgeGeometry'
import { AsyncState } from '@/components/AsyncState'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { CommentCount } from './CommentCount'
import { anchorKey } from './anchors'
import {
  CLASS_HEADER_HEIGHT,
  COMPARTMENT_PADDING,
  MEMBER_ROW_HEIGHT,
  layoutClassDiagram,
  type ClassDiagramLayout,
} from './classDiagramLayout'
import { CHANGE_SIGN, attributeSignature, methodSignature } from './signatures'

export interface ClassDiagramCanvasProps {
  diagram: ClassDiagram
  selected: FeedbackAnchor
  commentCounts: ReadonlyMap<string, number>
  onSelect: (anchor: FeedbackAnchor) => void
}

type PointContext = Omit<ClassDiagramCanvasProps, 'diagram'> & { diagramId: string }
const Points = createContext<PointContext | null>(null)

function usePoints(): PointContext {
  const context = useContext(Points)
  if (!context) throw new Error('ClassDiagramCanvas context is missing')
  return context
}

type ClassNode = Node<{ one: DiagramClass }, 'class'>
const NODE_TYPES = { class: ClassBox }

export function ClassDiagramCanvas(props: ClassDiagramCanvasProps) {
  return (
    <ReactFlowProvider>
      <ClassDiagramInner {...props} />
    </ReactFlowProvider>
  )
}

interface Drawing {
  diagram: ClassDiagram
  layout: ClassDiagramLayout
}

/**
 * A UML class diagram whose every part is a comment target. The layout is
 * computed, never dragged, so everyone discussing it sees the same picture.
 */
function ClassDiagramInner({ diagram, selected, commentCounts, onSelect }: ClassDiagramCanvasProps) {
  const { t } = useTranslation('proposals')
  const { screenToFlowPosition, setCenter, getZoom } = useReactFlow()
  const [drawing, setDrawing] = useState<Drawing | null>(null)
  const [error, setError] = useState<unknown>(null)
  const relationText = useMemo(
    () => (relation: ClassRelation) => {
      const sign = CHANGE_SIGN[relation.change ?? 'unchanged']
      return `${sign === '' ? '' : `${sign} `}${relation.label ?? t(`relationKind.${relation.kind}`)}`
    },
    [t],
  )

  useEffect(() => {
    let current = true
    layoutClassDiagram(diagram, relationText).then(
      (layout) => {
        if (!current) return
        setError(null)
        setDrawing({ diagram, layout })
      },
      (cause: unknown) => {
        if (current) setError(cause)
      },
    )
    return () => {
      current = false
    }
  }, [diagram, relationText])

  const nodes = useMemo<ClassNode[]>(
    () =>
      (drawing?.diagram.classes ?? []).map((one) => {
        const { x, y, width, height } = drawing?.layout.classes[one.classId] ?? { x: 0, y: 0, width: 0, height: 0 }
        return { id: one.classId, type: 'class', position: { x, y }, width, height, data: { one } }
      }),
    [drawing],
  )
  const context = useMemo(
    () => ({ diagramId: diagram.diagramId, selected, commentCounts, onSelect }),
    [diagram.diagramId, selected, commentCounts, onSelect],
  )

  // Tabbing to a row outside the viewport makes the browser scroll the clipped
  // canvas, which would tear it from its camera. Undo that and move the camera.
  const revealFocus = (event: FocusEvent<HTMLDivElement>) => {
    const surface = event.currentTarget
    for (let node = event.target.parentElement; node && surface.contains(node); node = node.parentElement) {
      node.scrollTop = 0
      node.scrollLeft = 0
    }
    const target = event.target.getBoundingClientRect()
    const view = surface.getBoundingClientRect()
    if (target.top >= view.top && target.bottom <= view.bottom && target.left >= view.left && target.right <= view.right) return
    const centre = screenToFlowPosition({ x: target.left + target.width / 2, y: target.top + target.height / 2 })
    void setCenter(centre.x, centre.y, { zoom: getZoom() })
  }

  return (
    <AsyncState
      isPending={drawing === null && error === null}
      isError={error !== null}
      error={error}
      emptyTitle=""
      className="m-3"
    >
      {drawing && (
        <div
          className="flex h-full min-h-0 flex-col"
          data-testid="class-diagram"
          role="group"
          aria-label={t('diagram.canvasLabel', { title: diagram.title })}
        >
          {/* A row of its own: floating controls would cover parts of a class. */}
          <ZoomBar />
          <div className="min-h-0 flex-1" onFocusCapture={revealFocus}>
            <Points.Provider value={context}>
              <ReactFlow
                nodes={nodes}
                edges={[]}
                nodeTypes={NODE_TYPES}
                onInit={(flow) => void openAtTopLeft(flow)}
                minZoom={0.2}
                maxZoom={2}
                nodesDraggable={false}
                nodesConnectable={false}
                nodesFocusable={false}
                elementsSelectable={false}
                disableKeyboardA11y
                className="bg-canvas"
              >
                <Background color="var(--canvas-grid)" gap={24} />
                <ViewportPortal>
                  <Relations drawing={drawing} textOf={relationText} />
                </ViewportPortal>
              </ReactFlow>
            </Points.Provider>
          </div>
        </div>
      )}
    </AsyncState>
  )
}

const OPENING_MARGIN = 16

/** Fits the diagram; one too large to stay readable starts at its first class. */
async function openAtTopLeft(flow: ReactFlowInstance<ClassNode, never>) {
  await flow.fitView({ padding: 0.08, minZoom: 0.6, maxZoom: 1 })
  const { x, y, zoom } = flow.getViewport()
  const bounds = flow.getNodesBounds(flow.getNodes())
  await flow.setViewport({
    x: Math.max(x, OPENING_MARGIN - bounds.x * zoom),
    y: Math.max(y, OPENING_MARGIN - bounds.y * zoom),
    zoom,
  })
}

function ZoomBar() {
  const { t } = useTranslation('proposals')
  const { zoomIn, zoomOut, fitView } = useReactFlow()
  const actions = [
    { label: t('diagram.zoomIn'), icon: ZoomIn, run: () => zoomIn() },
    { label: t('diagram.zoomOut'), icon: ZoomOut, run: () => zoomOut() },
    { label: t('diagram.fit'), icon: Maximize, run: () => fitView({ padding: 0.08, maxZoom: 1 }) },
  ]
  return (
    <div className="border-border bg-card flex h-8 shrink-0 justify-end border-b px-3">
      {actions.map(({ label, icon: Icon, run }) => (
        <Button key={label} variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={() => void run()}>
          <Icon aria-hidden="true" />
        </Button>
      ))}
    </div>
  )
}

/** One commentable spot of the diagram. */
function Point({
  anchor,
  change,
  className,
  style,
  label,
  children,
}: {
  anchor: FeedbackAnchor
  change: ProposedChange | undefined
  className?: string
  style?: React.CSSProperties
  /** Reported words of the point, for the accessible name. */
  label: string
  children: ReactNode
}) {
  const { t } = useTranslation('proposals')
  const { selected, commentCounts, onSelect } = usePoints()
  const key = anchorKey(anchor)
  const count = commentCounts.get(key) ?? 0
  const name = [
    label,
    ...(change && change !== 'unchanged' ? [t(`change.${change}`)] : []),
    ...(count > 0 ? [t('comments.openCount', { count })] : []),
  ].join(', ')
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={anchorKey(selected) === key}
      title={label}
      onClick={() => onSelect(anchor)}
      // React Flow switches pointer events off on nodes that are neither
      // draggable nor selectable, so every point has to claim its own.
      style={{ ...style, pointerEvents: 'auto' }}
      className={cn(
        'nodrag hover:bg-accent aria-pressed:bg-accent aria-pressed:outline-ring flex min-w-0 items-center gap-1.5 text-left aria-pressed:outline-2 aria-pressed:-outline-offset-2',
        className,
      )}
    >
      {children}
      <CommentCount count={count} />
    </button>
  )
}

function ChangeSign({ change }: { change: ProposedChange | undefined }) {
  return (
    <span aria-hidden="true" className="text-state-planned w-3 shrink-0 text-center font-mono font-bold">
      {CHANGE_SIGN[change ?? 'unchanged']}
    </span>
  )
}

const isChanged = (change: ProposedChange | undefined) => change !== undefined && change !== 'unchanged'

function ClassBox({ data: { one } }: NodeProps<ClassNode>) {
  const { t } = useTranslation('proposals')
  const { diagramId } = usePoints()
  const keyword = [
    ...(one.kind === 'class' ? [] : [t(`classKind.${one.kind}`)]),
    ...(one.stereotype === undefined ? [] : [one.stereotype]),
  ]
  const context = [...(keyword.length === 0 ? [] : [`«${keyword.join(', ')}»`]), ...(one.package === undefined ? [] : [one.package])]
  return (
    <section
      aria-label={one.name}
      data-testid="diagram-class"
      className={cn(
        'bg-card flex h-full w-full flex-col overflow-hidden rounded-sm border',
        isChanged(one.change) ? 'border-state-planned border-2 border-dashed' : 'border-graphite-400',
      )}
    >
      <Point
        anchor={{ type: 'class', diagramId, classId: one.classId }}
        change={one.change}
        label={one.name}
        className="bg-secondary w-full shrink-0 px-2"
        style={{ height: CLASS_HEADER_HEIGHT }}
      >
        <ChangeSign change={one.change} />
        <span className="flex min-w-0 flex-col">
          {context.length > 0 && <span className="text-muted-foreground truncate text-xs">{context.join(' · ')}</span>}
          <span
            className={cn(
              'truncate text-sm font-semibold',
              (one.kind === 'interface' || one.kind === 'abstract_class') && 'italic',
              one.change === 'remove' && 'line-through',
            )}
          >
            {one.name}
          </span>
        </span>
      </Point>
      <Compartment members={one.attributes} classId={one.classId} signature={attributeSignature} />
      <Compartment members={one.methods} classId={one.classId} signature={methodSignature} />
    </section>
  )
}

function Compartment<T extends ClassAttribute | ClassMethod>({
  members,
  classId,
  signature,
}: {
  members: readonly T[]
  classId: string
  signature: (member: T) => string
}) {
  const { diagramId } = usePoints()
  return (
    <div className="border-graphite-600 shrink-0 border-t" style={{ paddingBlock: COMPARTMENT_PADDING }}>
      {members.map((member) => (
        <Point
          key={member.memberId}
          anchor={{ type: 'member', diagramId, classId, memberId: member.memberId }}
          change={member.change}
          label={signature(member)}
          className={cn('w-full px-2 font-mono text-xs', isChanged(member.change) && 'bg-state-planned/10')}
          style={{ height: MEMBER_ROW_HEIGHT }}
        >
          <ChangeSign change={member.change} />
          <span
            className={cn(
              'truncate',
              member.static && 'underline underline-offset-2',
              'abstract' in member && member.abstract && 'italic',
              member.change === 'remove' && 'line-through',
            )}
          >
            {signature(member)}
          </span>
        </Point>
      ))}
    </div>
  )
}

const DASHED = new Set<ClassRelation['kind']>(['realization', 'dependency'])

function Relations({ drawing, textOf }: { drawing: Drawing; textOf: (relation: ClassRelation) => string }) {
  const { diagramId, selected } = usePoints()
  const id = useId()
  const marker = (name: string) => `url(#${id}${name})`
  const end: Record<ClassRelation['kind'], string | undefined> = {
    inheritance: marker('triangle'),
    realization: marker('triangle'),
    association: marker('arrow'),
    dependency: marker('arrow'),
    composition: undefined,
    aggregation: undefined,
  }
  const placed = drawing.diagram.relations.flatMap((relation) => {
    const place = drawing.layout.relations[relation.relationId]
    return place ? [{ relation, place }] : []
  })
  return (
    <>
      <svg aria-hidden="true" className="pointer-events-none absolute top-0 left-0 overflow-visible" width="1" height="1">
        <defs>
          {/* `context-stroke` is not drawn everywhere, so markers stay neutral. */}
          <marker id={`${id}triangle`} viewBox="0 0 16 16" refX="15" refY="8" markerWidth="16" markerHeight="16" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M1,1 L15,8 L1,15 Z" fill="var(--canvas)" stroke="var(--foreground)" strokeWidth="1.5" />
          </marker>
          <marker id={`${id}arrow`} viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M1,1 L11,6 L1,11" fill="none" stroke="var(--foreground)" strokeWidth="1.5" />
          </marker>
          {(['composition', 'aggregation'] as const).map((kind) => (
            <marker key={kind} id={`${id}${kind}`} viewBox="0 0 20 12" refX="1" refY="6" markerWidth="20" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M1,6 L10,1 L19,6 L10,11 Z" fill={kind === 'composition' ? 'var(--foreground)' : 'var(--canvas)'} stroke="var(--foreground)" strokeWidth="1.5" />
            </marker>
          ))}
        </defs>
        {placed.map(({ relation, place }) => (
          <path
            key={relation.relationId}
            d={roundedPolylinePath(place.points, 4)}
            fill="none"
            stroke={isChanged(relation.change) ? 'var(--state-planned)' : 'var(--graphite-400)'}
            strokeWidth={anchorKey(selected) === anchorKey({ type: 'relation', diagramId, relationId: relation.relationId }) ? 3 : 1.5}
            strokeDasharray={DASHED.has(relation.kind) ? '6 4' : undefined}
            markerStart={relation.kind === 'composition' || relation.kind === 'aggregation' ? marker(relation.kind) : undefined}
            markerEnd={end[relation.kind]}
          />
        ))}
      </svg>
      {placed.map(({ relation, place }) => (
        <div key={relation.relationId} className="contents">
          <Point
            anchor={{ type: 'relation', diagramId, relationId: relation.relationId }}
            change={relation.change}
            label={`${className(drawing, relation.sourceClassId)} → ${className(drawing, relation.targetClassId)}: ${textOf(relation)}`}
            className={cn(
              'bg-canvas absolute justify-center rounded-sm px-2 font-mono text-xs whitespace-nowrap',
              isChanged(relation.change) && 'text-state-planned',
              relation.change === 'remove' && 'line-through',
            )}
            style={{ left: place.label.x, top: place.label.y, minWidth: place.label.width, height: place.label.height }}
          >
            {textOf(relation)}
          </Point>
          {(['source', 'target'] as const).map((side) => {
            const corner = place[`${side}Multiplicity`]
            return (
              corner && (
                <span key={side} className="pointer-events-none absolute font-mono text-xs leading-4" style={{ left: corner.x, top: corner.y }}>
                  {relation[`${side}Multiplicity`]}
                </span>
              )
            )
          })}
        </div>
      ))}
    </>
  )
}

function className(drawing: Drawing, classId: string): string {
  return drawing.diagram.classes.find((one) => one.classId === classId)?.name ?? classId
}
