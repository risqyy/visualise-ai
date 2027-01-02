import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { queryKeys } from '@/api/queryKeys'
import type { ArchitectureResponse } from '@/api/types'
import { applyLiveEvent } from '@/api/useLiveStream'
import { DEFAULT_CAMERA, resetUiStore, useUiStore } from '@/state/uiStore'
import {
  BUNDLED_TOPIC_CHANNELS,
  activeChange,
  architectureWithChanges,
  NESTED_COMPONENTS,
  NESTED_RELATIONSHIPS,
  grownArchitectureResponse,
  nestedArchitectureResponse,
} from '@/test/architectureFixtures'
import { PROJECT_ID, RUN_ID, createFakeFetch, streamedEvent } from '@/test/fixtures'
import { renderApp } from '@/test/renderApp'

import { RELATIONSHIP_KIND_STYLES } from './relationshipKinds'
import { MIN_READABLE_ZOOM } from './detailLevel'

const WORKSPACE_URL = `/projects/${PROJECT_ID}/runs/${RUN_ID}`
const ARCHITECTURE_PATH = `/api/v1/projects/${PROJECT_ID}/architecture`
const BUNDLE_EDGE_ID = 'rel:platform.core.orders~>platform.bus'

/** ELK runs for real in these tests; it needs a moment on a nested model. */
const CANVAS_TIMEOUT = 15_000

/**
 * A fetch double whose architecture response can be swapped, so a test can
 * simulate a live update that really changes the model.
 */
function architectureFetch(initial: ArchitectureResponse) {
  const state = { response: initial }
  const fetchImpl = createFakeFetch({
    get [ARCHITECTURE_PATH]() {
      return state.response
    },
  })
  return {
    fetchImpl,
    publish(next: ArchitectureResponse) {
      state.response = next
    },
  }
}

/**
 * Renders the canvas with every container open.
 *
 * A project opens on its top levels with deeper containers collapsed (#34 /
 * ADR 0017), which is what `ArchitectureZoom.test.tsx` covers. The assertions
 * in this file are about bundling, selection and the camera on components that
 * sit three and four levels down, so they start from the state the user reaches
 * with "Gesamtkarte" — a real, reachable state, and the one these
 * tests have always described.
 */
function renderCanvas(
  url = WORKSPACE_URL,
  initial = nestedArchitectureResponse,
  collapsedComponentIds?: string[],
) {
  const architecture = architectureFetch(initial)
  if (collapsedComponentIds !== undefined) {
    useUiStore.getState().setCollapsedComponentIds(collapsedComponentIds)
  }
  const app = renderApp(url, {
    fetchImpl: architecture.fetchImpl,
    expandAllComponents: collapsedComponentIds === undefined,
  })
  return { ...app, ...architecture }
}

/** Resolves once the first ELK layout landed. */
async function waitForCanvas(): Promise<HTMLElement> {
  const canvas = await screen.findByTestId('architecture-canvas', undefined, {
    timeout: CANVAS_TIMEOUT,
  })
  await waitFor(
    () => expect(canvas.getAttribute('data-layouting')).toBe('false'),
    { timeout: CANVAS_TIMEOUT },
  )
  await waitForInitialFit(canvas)
  return canvas
}

/**
 * `data-layouting: false` only says that ELK is done.
 *
 * The automatic camera placement runs in an effect *after* the layout, so the
 * first `fitView` — and with it `data-fit-view-count`, the viewport transform
 * and the stored camera — is still one commit away when the flag flips.
 * Reading any of the three synchronously at that moment is a race that goes red
 * exactly when the machine is busy and green on every quiet developer laptop.
 */
async function waitForInitialFit(canvas: HTMLElement): Promise<void> {
  await waitFor(
    () => expect(Number(canvas.getAttribute('data-fit-view-count'))).toBeGreaterThan(0),
    { timeout: CANVAS_TIMEOUT },
  )
}

/** The rendered zoom and pan — the ground truth of where the camera is. */
function viewportTransform(): string {
  const viewport = document.querySelector<HTMLElement>('.react-flow__viewport')
  return viewport?.style.transform ?? ''
}

/**
 * Resolves once the camera stopped moving, i.e. once the one automatic fit of
 * the first model has run its course. Everything after this point must leave
 * the camera alone.
 */
async function waitForCameraSettled(): Promise<void> {
  // The initial fit always moves the camera off the default for this fixture.
  await waitFor(
    () => expect(useUiStore.getState().camera).not.toEqual(DEFAULT_CAMERA),
    { timeout: CANVAS_TIMEOUT },
  )
  let previous = useUiStore.getState().camera
  await waitFor(
    () => {
      const current = useUiStore.getState().camera
      const settled = current === previous
      previous = current
      expect(settled).toBe(true)
    },
    { timeout: CANVAS_TIMEOUT, interval: 40 },
  )
}

describe('architecture canvas — rendering', () => {
  it('locks navigation while selection, search and language changes remain available', async () => {
    const user = userEvent.setup()
    const { router, i18n } = renderCanvas()
    const canvas = await waitForCanvas()
    await waitForCameraSettled()
    const viewport = viewportTransform()
    const positions = useUiStore.getState().nodePositions
    const lock = screen.getByTestId('canvas-toggle-lock')
    expect(lock).toHaveAttribute('aria-pressed', 'false')
    expect(lock).toHaveTextContent('Entsperrt')
    await user.click(lock)
    expect(lock).toHaveAttribute('aria-pressed', 'true')
    expect(lock).toHaveTextContent('Gesperrt')
    expect(canvas).toHaveAttribute('data-canvas-locked', 'true')
    expect(screen.getByTestId('canvas-fit-view')).toBeDisabled()
    expect(screen.getByTestId('canvas-toggle-architecture-focus')).toBeDisabled()
    expect(document.querySelector('.react-flow__controls-zoomin')).toBeDisabled()
    expect(document.querySelector('.react-flow__controls-zoomout')).toBeDisabled()
    expect(screen.getByTestId('node-disclosure-platform')).toBeDisabled()
    // The library's middle-button exception precedes its panOnDrag guard.
    // Capture must cancel it without cancelling primary-button selection below.
    expect(fireEvent.mouseDown(screen.getByTestId('canvas-node-platform.core.orders'), {
      button: 1,
      buttons: 4,
    })).toBe(false)
    await user.click(screen.getByTestId('canvas-toggle-tools'))
    expect(screen.getByTestId('canvas-layout-top-down')).toBeDisabled()
    expect(screen.getByTestId('canvas-layout-left-right')).toBeDisabled()

    await user.click(screen.getByTestId('canvas-node-platform.core.orders'))
    await waitFor(() => expect(router.state.location.search).toEqual({ component: 'platform.core.orders' }))
    expect(screen.getByTestId('edge-path-rel:platform.core.orders~>platform.db'))
      .toHaveAttribute('data-component-related', 'true')
    await user.click(screen.getByTestId('canvas-component-search'))
    await user.type(screen.getByTestId('canvas-component-search-input'), 'routing')
    await user.click(screen.getByTestId('canvas-component-search-result'))
    await waitFor(() => expect(router.state.location.search).toEqual({ component: 'platform.api.http.router' }))
    expect(viewportTransform()).toBe(viewport)
    expect(useUiStore.getState().nodePositions).toEqual(positions)
    await act(async () => { await i18n.changeLanguage('en') })
    expect(lock).toHaveAccessibleName('Lock architecture view')
    expect(lock).toHaveTextContent('Locked')
    expect(lock).toHaveAttribute('aria-pressed', 'true')

    await user.click(lock)
    expect(lock).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('canvas-fit-view')).toBeEnabled()
    expect(screen.getByTestId('node-disclosure-platform')).toBeEnabled()
    expect(document.querySelector('.react-flow__controls-zoomin')).toBeEnabled()
    expect(viewportTransform()).toBe(viewport)
    expect(useUiStore.getState().nodePositions).toEqual(positions)
  }, CANVAS_TIMEOUT)

  it('hands a right-button press on a component to the pane unless the view is locked', async () => {
    const user = userEvent.setup()
    renderCanvas()
    await waitForCanvas()
    await waitForCameraSettled()
    const node = screen.getByTestId('canvas-node-platform.core.orders')
    const pane = document.querySelector<HTMLElement>('.react-flow__pane')!
    // Components sit inside the pane, so their own presses bubble through it.
    const targets: (EventTarget | null)[] = []
    pane.addEventListener('mousedown', (event) => {
      targets.push(event.target)
      // jsdom events have no `view`, which d3 needs; e2e 32 covers the movement.
      event.stopPropagation()
    })
    const press = { button: 2, buttons: 2 }

    fireEvent.mouseDown(node, press)
    expect(targets).toEqual([pane])
    expect(fireEvent.contextMenu(node), 'no browser menu').toBe(false)

    await user.click(screen.getByTestId('canvas-toggle-lock'))
    targets.length = 0
    fireEvent.mouseDown(node, press)
    expect(targets).not.toContain(pane)
    expect(fireEvent.contextMenu(node)).toBe(true)
  }, CANVAS_TIMEOUT)

  it('still places the first model when the view was locked before loading', async () => {
    useUiStore.getState().setCanvasLocked(true)
    renderCanvas()
    const canvas = await waitForCanvas()
    expect(canvas).toHaveAttribute('data-canvas-locked', 'true')
    expect(useUiStore.getState().camera).not.toEqual(DEFAULT_CAMERA)
    expect(screen.getByTestId('canvas-fit-view')).toBeDisabled()
  }, CANVAS_TIMEOUT)

  it('cancels a queued fit when locking during relayout and never replays it on unlock', async () => {
    renderCanvas(WORKSPACE_URL, nestedArchitectureResponse, ['platform.api', 'platform.core'])
    const canvas = await waitForCanvas()
    await waitForCameraSettled()
    const viewport = viewportTransform()
    const fitCount = canvas.getAttribute('data-fit-view-count')
    // The first click schedules a fit for the expanded model; the second
    // happens before ELK can finish that asynchronous layout.
    act(() => {
      screen.getByTestId('canvas-fit-view').click()
      screen.getByTestId('canvas-toggle-lock').click()
    })
    await screen.findByTestId('canvas-node-platform.api.http.router')
    await waitFor(() => expect(canvas).toHaveAttribute('data-layouting', 'false'))
    expect(viewportTransform()).toBe(viewport)
    expect(canvas.getAttribute('data-fit-view-count')).toBe(fitCount)
    act(() => { screen.getByTestId('canvas-toggle-lock').click() })
    expect(viewportTransform()).toBe(viewport)
    expect(canvas.getAttribute('data-fit-view-count')).toBe(fitCount)
  }, CANVAS_TIMEOUT)

  it(
    'renders every component of the nested snapshot as a node',
    async () => {
      renderCanvas()
      const canvas = await waitForCanvas()

      expect(canvas.getAttribute('data-node-count')).toBe(
        String(NESTED_COMPONENTS.length),
      )

      for (const component of NESTED_COMPONENTS) {
        const node = await screen.findByTestId(`canvas-node-${component.componentId}`)
        expect(within(node).getByTestId('node-name')).toHaveTextContent(component.name)
      }

      // Containers render as compound nodes, leaves do not.
      expect(screen.getByTestId('canvas-node-platform')).toHaveAttribute(
        'data-compound',
        'true',
      )
      expect(
        screen.getByTestId('canvas-node-platform.api.http.router'),
      ).not.toHaveAttribute('data-compound')
    },
    CANVAS_TIMEOUT,
  )

  it(
    'draws one edge per node pair and keeps all eight relationships',
    async () => {
      renderCanvas()
      const canvas = await waitForCanvas()

      // Six pairs carry eight relationships — three NATS topics share a pair.
      expect(canvas.getAttribute('data-edge-count')).toBe('6')
      expect(NESTED_RELATIONSHIPS).toHaveLength(8)
    },
    CANVAS_TIMEOUT,
  )

  it(
    'keeps a nested edge label above its own SVG hit path',
    async () => {
      renderCanvas()
      await waitForCanvas()

      const label = await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)
      const edgeGroup = document.querySelector<SVGGElement>(
        `.react-flow__edge[data-id="${BUNDLE_EDGE_ID}"]`,
      )
      const edgeSvg = edgeGroup?.closest('svg')
      const renderer = document.querySelector<HTMLElement>(
        '.react-flow__edgelabel-renderer',
      )

      expect(edgeSvg).not.toBeNull()
      expect(renderer).not.toBeNull()
      // The portal stays unstacked. The label itself carries the contextual
      // z-index, so a deeper parent chain cannot put its transparent SVG hit
      // path in front of the button.
      expect(renderer).not.toHaveStyle({ zIndex: '1' })
      expect(Number(label.style.zIndex)).toBeGreaterThan(
        Number(edgeSvg?.style.zIndex ?? 0),
      )
    },
    CANVAS_TIMEOUT,
  )
})

describe('architecture canvas — colour-independent relationship kinds', () => {
  it('gives every kind a unique stroke pattern, an arrow head and a badge', () => {
    const dashArrays = RELATIONSHIP_KIND_STYLES.map((style) => style.strokeDasharray)
    const abbreviations = RELATIONSHIP_KIND_STYLES.map((style) => style.abbreviation)

    expect(RELATIONSHIP_KIND_STYLES).toHaveLength(6)
    // The stroke pattern alone already separates all six kinds…
    expect(new Set(dashArrays).size).toBe(6)
    // …and so does the badge text.
    expect(new Set(abbreviations).size).toBe(6)
    // Two different arrow heads add a third channel.
    expect(new Set(RELATIONSHIP_KIND_STYLES.map((style) => style.marker)).size).toBe(2)
    // None of the styles carries a colour at all: colour is reserved for the
    // work states, so a kind must survive a greyscale screenshot.
    for (const style of RELATIONSHIP_KIND_STYLES) {
      expect(Object.keys(style)).not.toContain('color')
      expect(Object.keys(style)).not.toContain('colorVar')
    }
  })

  it(
    'renders the drawn edge with its kind as stroke pattern and marker, not colour',
    async () => {
      renderCanvas()
      await waitForCanvas()

      // `platform.core.orders -> platform.db` is the single `data` edge.
      const path = await screen.findByTestId(
        'edge-path-rel:platform.core.orders~>platform.db',
      )
      expect(path).toHaveAttribute('data-relationship-kind', 'data')
      expect(path).toHaveAttribute('stroke-dasharray', '2 4')
      expect(path.getAttribute('marker-end')).toContain('vai-edge-marker-arrow')
      // The stroke itself is the neutral graphite of every edge.
      expect(path).toHaveAttribute('stroke', 'currentColor')
      expect(path.getAttribute('class')).toContain('text-muted-foreground')
    },
    CANVAS_TIMEOUT,
  )

  it('lists all six kinds in the legend with their line style and marker', async () => {
    renderCanvas()
    await waitForCanvas()

    for (const style of RELATIONSHIP_KIND_STYLES) {
      const entry = screen.getByTestId(`relationship-legend-${style.id}`)
      expect(entry).toHaveAttribute('data-dasharray', style.strokeDasharray)
      expect(entry).toHaveAttribute('data-marker', style.marker)
      expect(entry).toHaveTextContent(style.abbreviation)
    }
  })
})

describe('architecture canvas — edge bundling stays resolvable', () => {
  it(
    'keeps one bundle arrow when zooming in and expands only on explicit keyboard disclosure',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      const canvas = await waitForCanvas()
      await waitForCameraSettled()
      const zoomIn = document.querySelector<HTMLButtonElement>('.react-flow__controls-zoomin')
      expect(zoomIn).not.toBeNull()
      for (let attempt = 0; attempt < 8 && canvas.getAttribute('data-detail-level') !== 'full'; attempt += 1) {
        const before = Number(canvas.getAttribute('data-canvas-zoom'))
        await user.click(zoomIn!)
        await waitFor(() => expect(Number(canvas.getAttribute('data-canvas-zoom'))).toBeGreaterThan(before))
        await waitForCameraSettled()
      }
      expect(canvas).toHaveAttribute('data-detail-level', 'full')
      expect(document.querySelectorAll('path[data-relationship-kind]')).toHaveLength(6)
      expect(screen.getByTestId(`edge-path-${BUNDLE_EDGE_ID}`)).toBeInTheDocument()
      expect(screen.queryByTestId('edge-label-r-05')).not.toBeInTheDocument()

      const bundle = screen.getByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)
      act(() => bundle.focus())
      await user.keyboard('{Enter}')
      expect(document.querySelectorAll('path[data-relationship-kind]')).toHaveLength(8)
      for (const id of ['r-05', 'r-06', 'r-07']) {
        expect(screen.getByTestId(`edge-label-${id}`)).toBeInTheDocument()
      }
      expect(useUiStore.getState().selectedRelationshipId).toBeNull()

      act(() => screen.getByTestId(`edge-collapse-${BUNDLE_EDGE_ID}`).focus())
      await user.keyboard('{Enter}')
      expect(document.querySelectorAll('path[data-relationship-kind]')).toHaveLength(6)
      expect(screen.getByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)).toBeInTheDocument()
    },
    CANVAS_TIMEOUT,
  )

  it(
    'selects a single relationship from its line in the overview',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas()
      const canvas = await waitForCanvas()

      // The initial fit intentionally stays readable. Explicitly fitting the
      // whole model gives this test the actual overview interaction state.
      await user.click(screen.getByTestId('canvas-fit-view'))
      await waitFor(() => expect(canvas).toHaveAttribute('data-detail-level', 'minimal'))

      // Individual labels stay hidden at overview so the graph does not become
      // a wall of long reported values. The line itself remains the hit target.
      expect(screen.queryByTestId('edge-label-r-01')).not.toBeInTheDocument()
      await user.click(
        screen.getByTestId('edge-path-rel:platform.api.http.router~>platform.core.orders'),
      )

      await waitFor(() =>
        expect(router.state.location.search).toEqual({ relationship: 'r-01' }),
      )
      expect(await screen.findByTestId('inspector-relationship-context')).toHaveAttribute(
        'data-relationship-id',
        'r-01',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'bundles the three NATS topics and makes each of them reachable by clicking',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      await waitForCanvas()

      // Folded: one collector edge carrying the count.
      const bundle = await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)
      expect(bundle).toHaveTextContent('3 × NATS')
      for (const channel of BUNDLED_TOPIC_CHANNELS) {
        expect(screen.queryByText(new RegExp(channel))).not.toBeInTheDocument()
      }

      // Unfolding it is an interaction on the canvas, available at any zoom.
      await user.click(bundle)
      // Opening a bundle is a disclosure action, not an implicit selection of
      // whichever relationship happens to be first in its list.
      expect(useUiStore.getState().selectedRelationshipId).toBeNull()

      // Every single topic is now individually addressable, labelled with its
      // own channel — the bundle was a rendering, never a merge.
      for (const relationshipId of ['r-05', 'r-06', 'r-07']) {
        const label = screen.getByTestId(`edge-label-${relationshipId}`)
        const channel = NESTED_RELATIONSHIPS.find(
          (relationship) => relationship.relationshipId === relationshipId,
        )?.channel
        expect(channel).toBeTruthy()
        expect(label).toHaveTextContent(`NATS · ${channel}`)
        expect(label).toHaveAttribute('title', expect.stringContaining('publish'))

        const path = screen.getByTestId(`edge-path-${relationshipId}`)
        expect(path).toHaveAttribute('data-relationship-kind', 'nats_topic')
      }

      // The three lines are drawn as separate, parallel paths.
      const paths = ['r-05', 'r-06', 'r-07'].map((id) =>
        screen.getByTestId(`edge-path-${id}`).getAttribute('d'),
      )
      expect(new Set(paths).size).toBe(3)

      // Folding it again returns to the collector edge.
      await user.click(screen.getByTestId(`edge-collapse-${BUNDLE_EDGE_ID}`))
      expect(screen.getByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)).toBeInTheDocument()
      expect(screen.queryByTestId('edge-label-r-05')).not.toBeInTheDocument()
    },
    CANVAS_TIMEOUT,
  )

  it(
    'keeps a bundled relationship inspectable from the icon-only map control',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas()
      const canvas = await waitForCanvas()

      await user.click(screen.getByTestId('canvas-fit-view'))
      await waitFor(() => expect(canvas).toHaveAttribute('data-detail-level', 'minimal'))

      const bundle = await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)
      expect(bundle).toHaveAttribute('title', expect.stringContaining('Inspector'))
      expect(bundle).toHaveAttribute('aria-label', expect.stringContaining('Inspector'))
      expect(bundle.querySelector('svg')).toBeInTheDocument()
      expect(bundle.textContent).not.toContain('NATS')

      // Map-level activation selects a real member, so the inspector can show
      // the selected relationship and the complete bundle without tiny labels.
      await user.click(bundle)
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ relationship: 'r-05' }),
      )
      expect(await screen.findByTestId('inspector-relationship-context')).toHaveAttribute(
        'data-relationship-id',
        'r-05',
      )
      expect(screen.getByTestId('inspector-relationship-bundle')).toHaveTextContent(
        'NATS · orders.created',
      )
      expect(screen.queryByTestId('edge-label-r-05')).not.toBeInTheDocument()
    },
    CANVAS_TIMEOUT,
  )

  it(
    'selects the first bundle member from the map control when another member is selected',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas(`${WORKSPACE_URL}?relationship=r-06`)
      const canvas = await waitForCanvas()

      await user.click(screen.getByTestId('canvas-fit-view'))
      await waitFor(() => expect(canvas).toHaveAttribute('data-detail-level', 'minimal'))

      await user.click(await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`))

      await waitFor(() =>
        expect(router.state.location.search).toEqual({ relationship: 'r-05' }),
      )
      expect(await screen.findByTestId('inspector-relationship-context')).toHaveAttribute(
        'data-relationship-id',
        'r-05',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'selecting one topic of an unfolded bundle marks exactly that relationship',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      await waitForCanvas()

      await user.click(await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`))
      await user.click(screen.getByTestId('edge-label-r-06'))

      expect(useUiStore.getState().selectedRelationshipId).toBe('r-06')
      await waitFor(() => {
        expect(screen.getByTestId('edge-path-r-06')).not.toHaveClass('opacity-25')
        expect(screen.getByTestId('edge-path-r-05')).toHaveClass('opacity-25')
        expect(screen.getByTestId('edge-path-r-07')).toHaveClass('opacity-25')
        expect(screen.getByTestId('edge-label-r-06')).not.toHaveClass('opacity-25')
        expect(screen.getByTestId('edge-label-r-05')).toHaveClass('opacity-25')
        expect(screen.getByTestId('edge-label-r-06')).toHaveAttribute('aria-current', 'true')
        expect(screen.getByTestId('edge-label-r-05')).not.toHaveAttribute('aria-current')
      })
    },
    CANVAS_TIMEOUT,
  )

  it(
    'writes an individual relationship selection to the URL and inspector',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas()
      await waitForCanvas()

      await user.click(await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`))
      await user.click(screen.getByTestId('edge-label-r-06'))

      await waitFor(() =>
        expect(router.state.location.search).toEqual({ relationship: 'r-06' }),
      )
      expect(await screen.findByTestId('inspector-relationship-context')).toHaveAttribute(
        'data-relationship-id',
        'r-06',
      )
      expect(screen.getByTestId('inspector-relationship-bundle')).toHaveTextContent(
        'NATS · orders.cancelled',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'restores a relationship selection from a deep link without selecting a component',
    async () => {
      const { router } = renderCanvas(`${WORKSPACE_URL}?relationship=r-06`)
      await waitForCanvas()

      await waitFor(() =>
        expect(router.state.location.search).toEqual({ relationship: 'r-06' }),
      )
      expect(await screen.findByTestId('inspector-relationship-context')).toBeInTheDocument()
      expect(useUiStore.getState().selectedComponentId).toBeNull()
      expect(useUiStore.getState().selectedRelationshipId).toBe('r-06')
    },
    CANVAS_TIMEOUT,
  )

  it(
    'keeps the canvas undimmed for a valid-looking but missing relationship id',
    async () => {
      const { router } = renderCanvas(`${WORKSPACE_URL}?relationship=not-in-snapshot`)
      await waitForCanvas()

      await waitFor(() =>
        expect(router.state.location.search).toEqual({
          relationship: 'not-in-snapshot',
        }),
      )
      expect(await screen.findByTestId('inspector-relationship-context')).toHaveTextContent(
        'nicht im aktuellen Architektur-Snapshot',
      )
      expect(
        screen.getByTestId('edge-path-rel:platform.api.http.router~>platform.core.orders'),
      ).not.toHaveClass('opacity-25')
      expect(screen.getByTestId('canvas-node-platform.db')).not.toHaveAttribute(
        'data-relationship-selected',
        'true',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'does not resurrect a stale store relationship when the URL has no selection',
    async () => {
      useUiStore.getState().setSelectedRelationshipId('r-06')
      const { router } = renderCanvas()
      await waitForCanvas()

      expect(router.state.location.search).toEqual({})
      expect(
        screen.getByTestId('edge-path-rel:platform.api.http.router~>platform.core.orders'),
      ).not.toHaveClass('opacity-25')
      expect(
        screen.getByTestId('edge-path-rel:platform.core.orders~>platform.bus'),
      ).not.toHaveClass('opacity-25')
    },
    CANVAS_TIMEOUT,
  )

  it(
    'clears a selected relationship when Escape is pressed on the folded bundle control',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas(`${WORKSPACE_URL}?relationship=r-06`)
      await waitForCanvas()

      const bundle = await screen.findByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`)
      act(() => bundle.focus())
      await user.keyboard('{Escape}')

      await waitFor(() => expect(router.state.location.search).toEqual({}))
      expect(useUiStore.getState().selectedRelationshipId).toBeNull()
      expect(document.activeElement).toBe(bundle)
    },
    CANVAS_TIMEOUT,
  )
})

describe('architecture canvas — selection', () => {
  it('keeps reported work-state and relationship-kind markers when highlighting dependencies', async () => {
    const user = userEvent.setup()
    const relationship = NESTED_RELATIONSHIPS.find((entry) => entry.relationshipId === 'r-03')!
    renderCanvas(WORKSPACE_URL, architectureWithChanges([activeChange({
      targetKind: 'relationship', targetId: relationship.relationshipId,
      operation: 'modify', snapshot: { ...relationship },
    })]))
    await waitForCanvas()
    const path = screen.getByTestId('edge-path-rel:platform.core.orders~>platform.db')
    const statePath = screen.getByTestId('edge-path-rel:platform.core.orders~>platform.db-state')
    const kindPattern = path.getAttribute('data-dasharray')
    const statePattern = statePath.getAttribute('data-state-dasharray')
    const stateColour = statePath.getAttribute('stroke')
    await user.click(screen.getByTestId('canvas-node-platform.core.orders'))
    expect(path).toHaveAttribute('data-component-related', 'true')
    expect(path).toHaveClass('text-ring')
    expect(path).toHaveAttribute('data-dasharray', kindPattern)
    expect(statePath).toHaveAttribute('stroke', stateColour)
    expect(statePath).toHaveAttribute('data-state-dasharray', statePattern)
    expect(screen.getByTestId('overlay-mark-relationship-r-03')).toHaveAttribute('data-work-state', 'planned')
  }, CANVAS_TIMEOUT)

  it('highlights every incident relationship without moving the camera or selecting a bundle member', async () => {
    const user = userEvent.setup()
    const { router } = renderCanvas()
    await waitForCanvas()
    await waitForCameraSettled()
    const cameraBefore = viewportTransform()
    const incoming = screen.getByTestId('edge-path-rel:platform.api.http.router~>platform.core.orders')
    const outgoing = screen.getByTestId('edge-path-rel:platform.core.orders~>platform.db')
    const unrelated = screen.getByTestId('edge-path-rel:platform.core.billing~>external.payments')
    await user.click(screen.getByTestId('canvas-node-platform.core.orders'))
    expect(incoming).toHaveAttribute('data-component-related', 'true')
    expect(outgoing).toHaveAttribute('data-component-related', 'true')
    expect(unrelated).toHaveClass('opacity-25')
    expect(viewportTransform()).toBe(cameraBefore)
    await user.click(screen.getByTestId(`edge-bundle-${BUNDLE_EDGE_ID}`))
    for (const id of ['r-05', 'r-06', 'r-07']) {
      expect(screen.getByTestId(`edge-path-${id}`)).toHaveAttribute('data-component-related', 'true')
      expect(screen.getByTestId(`edge-label-${id}`)).not.toHaveAttribute('aria-current')
    }
    expect(router.state.location.search).toEqual({ component: 'platform.core.orders' })
    await user.click(screen.getByTestId('canvas-node-platform.core.orders'))
    expect(incoming).not.toHaveAttribute('data-component-related')
    expect(unrelated).not.toHaveClass('opacity-25')
    expect(viewportTransform()).toBe(cameraBefore)
  }, CANVAS_TIMEOUT)

  it('does not dim the canvas for a missing component selection', async () => {
    renderCanvas(`${WORKSPACE_URL}?component=missing-component`)
    await waitForCanvas()
    for (const path of document.querySelectorAll('path[data-relationship-kind]')) {
      expect(path).not.toHaveClass('opacity-25')
      expect(path).not.toHaveAttribute('data-component-related')
    }
  }, CANVAS_TIMEOUT)

  it(
    'searches name, kind, technology, tags and id, then selects the result',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas()
      await waitForCanvas()

      await user.click(screen.getByTestId('canvas-component-search'))
      const input = screen.getByTestId('canvas-component-search-input')
      expect(
        screen.getByText('Nach Name, Art, Technologie, Tag oder Komponenten-ID suchen.'),
      ).toBeVisible()

      input.focus()
      await user.keyboard('routing')
      const result = screen.getByTestId('canvas-component-search-result')
      expect(result).toHaveAttribute('data-component-id', 'platform.api.http.router')
      expect(result).toHaveTextContent('Router')
      expect(result).toHaveTextContent('Modul')
      expect(result).toHaveTextContent('Shop Platform / API Gateway / HTTP Layer')

      await user.click(result)
      await waitFor(() =>
        expect(router.state.location.search).toEqual({
          component: 'platform.api.http.router',
        }),
      )
      expect(screen.getByTestId('inspector-context')).toHaveAttribute(
        'data-component-id',
        'platform.api.http.router',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'opens search with the command shortcut and reports an empty result state',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      await waitForCanvas()

      const trigger = screen.getByTestId('canvas-component-search')
      trigger.focus()
      await user.keyboard('{Control>}k{/Control}')
      const input = screen.getByTestId('canvas-component-search-input')
      input.focus()
      await user.keyboard('does-not-exist')

      expect(screen.getByText('Keine passende Komponente gefunden.')).toBeVisible()
      await user.keyboard('{Escape}')
      expect(screen.queryByTestId('canvas-component-search-input')).not.toBeInTheDocument()
    },
    CANVAS_TIMEOUT,
  )

  it(
    'announces the active search result while navigating with the arrow keys',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      await waitForCanvas()

      await user.click(screen.getByTestId('canvas-component-search'))
      const input = screen.getByTestId('canvas-component-search-input')
      input.focus()
      await user.keyboard('service')

      const results = screen.getAllByTestId('canvas-component-search-result')
      expect(input).toHaveAttribute('role', 'combobox')
      expect(input).toHaveAttribute('aria-controls', 'canvas-component-search-results')
      expect(input).toHaveAttribute('aria-expanded', 'true')
      expect(input).toHaveAttribute(
        'aria-activedescendant',
        results[0]?.getAttribute('id') ?? '',
      )
      expect(results[0]).toHaveAttribute('aria-selected', 'true')
      expect(results[1]).toHaveAttribute('aria-selected', 'false')

      await user.keyboard('{ArrowDown}')
      expect(input).toHaveAttribute(
        'aria-activedescendant',
        results[1]?.getAttribute('id') ?? '',
      )
      expect(results[0]).toHaveAttribute('aria-selected', 'false')
      expect(results[1]).toHaveAttribute('aria-selected', 'true')
    },
    CANVAS_TIMEOUT,
  )

  it(
    'opens only target ancestors and keeps independent nested collapse state',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas(WORKSPACE_URL, nestedArchitectureResponse, [
        'platform.api',
        'platform.api.http',
        'platform.core',
      ])
      await waitForCanvas()

      await user.click(screen.getByTestId('canvas-component-search'))
      const input = screen.getByTestId('canvas-component-search-input')
      input.focus()
      await user.keyboard('gRPC Layer')
      await user.click(screen.getByTestId('canvas-component-search-result'))

      await waitFor(() =>
        expect(router.state.location.search).toEqual({ component: 'platform.api.grpc' }),
      )
      await waitForCanvas()

      expect(screen.getByTestId('canvas-node-platform.api.grpc')).toBeVisible()
      expect(screen.getByTestId('node-disclosure-platform.api.http')).toHaveAttribute(
        'aria-expanded',
        'false',
      )
      expect(screen.getByTestId('node-disclosure-platform.core')).toHaveAttribute(
        'aria-expanded',
        'false',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'writes the clicked component into the `component` search parameter',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas()
      await waitForCanvas()

      expect(router.state.location.search).toEqual({})

      await user.click(await screen.findByTestId('canvas-node-platform.core.orders'))

      await waitFor(() =>
        expect(router.state.location.search).toEqual({
          component: 'platform.core.orders',
        }),
      )

      // The URL is the single source of truth; the canvas mirrors it back.
      await waitFor(() =>
        expect(screen.getByTestId('canvas-node-platform.core.orders')).toHaveAttribute(
          'data-selected',
          'true',
        ),
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'restores the selection from a deep link without a click',
    async () => {
      renderCanvas(`${WORKSPACE_URL}?component=platform.db`)
      await waitForCanvas()

      await waitFor(() =>
        expect(screen.getByTestId('canvas-node-platform.db')).toHaveAttribute(
          'data-selected',
          'true',
        ),
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'uses the URL orientation and switches handles and camera explicitly',
    async () => {
      const user = userEvent.setup()
      const { router } = renderCanvas(`${WORKSPACE_URL}?layout=left-right`)
      const canvas = await waitForCanvas()

      expect(canvas).toHaveAttribute('data-layout-orientation', 'left-right')
      expect(
        document.querySelector('.react-flow__node[data-id="platform"] .react-flow__handle-right'),
      ).not.toBeNull()
      expect(canvas).toHaveAttribute('data-fit-view-count', '1')

      await user.click(screen.getByTestId('canvas-toggle-tools'))
      expect(screen.getByTestId('canvas-toggle-tools')).toHaveAttribute('aria-expanded', 'true')
      await user.click(screen.getByTestId('canvas-layout-top-down'))
      await waitFor(() =>
        expect(canvas).toHaveAttribute('data-layout-orientation', 'top-down'),
      )
      await waitFor(() => expect(canvas).toHaveAttribute('data-layouting', 'false'))
      await waitFor(() => expect(canvas).toHaveAttribute('data-fit-view-count', '2'))

      expect(router.state.location.search).toMatchObject({ layout: 'top-down' })
      expect(
        document.querySelector('.react-flow__node[data-id="platform"] .react-flow__handle-bottom'),
      ).not.toBeNull()
    },
    CANVAS_TIMEOUT,
  )
})

describe('architecture canvas — live updates never move the camera', () => {
  it(
    'restores a saved whole-map camera below the usual zoom floor without clamping or refitting',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      await waitForCanvas()
      // The default entry still prioritizes readable text. A later explicit
      // overview can legitimately persist a much smaller camera for this view.
      expect(useUiStore.getState().camera.zoom).toBeGreaterThanOrEqual(MIN_READABLE_ZOOM)
      const saved = { x: 143, y: 87, zoom: 0.07 }
      act(() => useUiStore.getState().setCamera(saved))
      cleanup()

      for (let remount = 0; remount < 2; remount += 1) {
        renderCanvas()
        const canvas = await screen.findByTestId('architecture-canvas')
        await waitFor(() => expect(canvas).toHaveAttribute('data-layouting', 'false'))
        await waitFor(() => expect(viewportTransform()).toContain('scale(0.07)'))
        expect(useUiStore.getState().camera).toEqual(saved)
        expect(canvas).toHaveAttribute('data-fit-view-count', '0')

        // Exercise React Flow's native zoom limit, not only the persisted
        // store or our data attributes: zooming out at the restored floor must
        // keep the drawn viewport there instead of snapping back to 0.12.
        await user.click(document.querySelector<HTMLButtonElement>('.react-flow__controls-zoomout')!)
        await waitFor(() => expect(viewportTransform()).toContain('scale(0.07)'))
        expect(useUiStore.getState().camera).toEqual(saved)
        expect(canvas).toHaveAttribute('data-fit-view-count', '0')
        cleanup()
      }
    },
    CANVAS_TIMEOUT,
  )

  it(
    'drops pending search focus when orientation changes during the relayout',
    async () => {
      const user = userEvent.setup()
      const collapsed = ['platform.api', 'platform.api.http', 'platform.core']

      // Establish the camera produced by the explicit orientation fit without
      // any pending search action to compare against below.
      renderCanvas(
        `${WORKSPACE_URL}?component=platform.api.grpc`,
        nestedArchitectureResponse,
        collapsed,
      )
      await waitForCanvas()
      await user.click(screen.getByTestId('canvas-toggle-tools'))
      expect(screen.getByTestId('canvas-toggle-tools')).toHaveAttribute('aria-expanded', 'true')
      await user.click(screen.getByTestId('canvas-layout-left-right'))
      await waitFor(() =>
        expect(screen.getByTestId('architecture-canvas')).toHaveAttribute(
          'data-layouting',
          'false',
        ),
      )
      await waitFor(() =>
        expect(screen.getByTestId('architecture-canvas')).toHaveAttribute(
          'data-fit-view-count',
          '2',
        ),
      )
      const cameraAfterOrientation = useUiStore.getState().camera

      cleanup()
      resetUiStore()

      const rendered = renderCanvas(WORKSPACE_URL, nestedArchitectureResponse, collapsed)
      await waitForCanvas()
      await user.click(screen.getByTestId('canvas-toggle-tools'))
      expect(screen.getByTestId('canvas-toggle-tools')).toHaveAttribute('aria-expanded', 'true')
      await user.click(screen.getByTestId('canvas-component-search'))
      const input = screen.getByTestId('canvas-component-search-input')
      input.focus()
      await user.keyboard('gRPC Layer')
      await user.click(screen.getByTestId('canvas-component-search-result'))

      // The search has opened a collapsed ancestor, so ELK is still solving the
      // graph when this explicit camera action arrives.
      expect(rendered.router.state.location.search).toEqual({
        component: 'platform.api.grpc',
      })
      await user.click(screen.getByTestId('canvas-layout-left-right'))
      await waitFor(() =>
        expect(screen.getByTestId('architecture-canvas')).toHaveAttribute(
          'data-layouting',
          'false',
        ),
      )

      // Orientation owns the resulting camera. A stale search focus would add
      // another pan after this fit and produce a different viewport.
      // ELK completion precedes the effect that applies the explicit fit.
      await waitFor(() =>
        expect(screen.getByTestId('architecture-canvas')).toHaveAttribute(
          'data-fit-view-count',
          '2',
        ),
      )
      expect(useUiStore.getState().camera).toEqual(cameraAfterOrientation)
    },
    CANVAS_TIMEOUT,
  )

  it(
    'does not replay a completed no-relayout search focus after a live re-layout',
    async () => {
      const user = userEvent.setup()
      const { queryClient, publish } = renderCanvas()
      const canvas = await waitForCanvas()

      await user.click(screen.getByTestId('canvas-component-search'))
      const input = screen.getByTestId('canvas-component-search-input')
      input.focus()
      await user.keyboard('platform.db')
      await user.click(screen.getByTestId('canvas-component-search-result'))
      await waitFor(() => expect(canvas).toHaveAttribute('data-layouting', 'false'))

      const cameraAfterSearch = useUiStore.getState().camera
      const transformAfterSearch = viewportTransform()
      expect(canvas).toHaveAttribute('data-fit-view-count', '1')

      // An equal refetch is deliberately quiet too; the pending search ref must
      // not turn a data refresh into a second focus request.
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: queryKeys.architecture(PROJECT_ID) })
      })
      expect(viewportTransform()).toBe(transformAfterSearch)
      expect(useUiStore.getState().camera).toEqual(cameraAfterSearch)

      publish(grownArchitectureResponse)
      await act(async () => {
        applyLiveEvent(
          queryClient,
          streamedEvent('architecture.snapshot_published', {
            snapshotId: 'snapshot-after-search',
            components: grownArchitectureResponse.components,
            relationships: grownArchitectureResponse.relationships,
          }),
        )
      })
      await waitFor(
        () => expect(canvas).toHaveAttribute('data-layouting', 'false'),
        { timeout: CANVAS_TIMEOUT },
      )

      expect(viewportTransform()).toBe(transformAfterSearch)
      expect(useUiStore.getState().camera).toEqual(cameraAfterSearch)
      expect(canvas).toHaveAttribute('data-fit-view-count', '1')
    },
    CANVAS_TIMEOUT,
  )

  it(
    'keeps zoom, pan and selection when the architecture is replaced live',
    async () => {
      const { queryClient, publish } = renderCanvas(
        `${WORKSPACE_URL}?component=platform.db`,
      )
      const canvas = await waitForCanvas()

      // The one automatic camera movement: the first model of this project.
      expect(canvas.getAttribute('data-fit-view-count')).toBe('1')
      await waitForCameraSettled()

      const cameraBefore = useUiStore.getState().camera
      const transformBefore = viewportTransform()
      expect(transformBefore).not.toBe('')
      expect(useUiStore.getState().selectedComponentId).toBe('platform.db')

      // A real live event: a replacing architecture snapshot, routed through
      // the very same code path the SSE client uses.
      publish(grownArchitectureResponse)
      await act(async () => {
        applyLiveEvent(
          queryClient,
          streamedEvent('architecture.snapshot_published', {
            snapshotId: 'snapshot-2',
            components: grownArchitectureResponse.components,
            relationships: grownArchitectureResponse.relationships,
          }),
        )
      })

      // The new component really arrived…
      expect(
        await screen.findByTestId('canvas-node-platform.core.shipping', undefined, {
          timeout: CANVAS_TIMEOUT,
        }),
      ).toBeInTheDocument()
      await waitFor(
        () => expect(canvas.getAttribute('data-layouting')).toBe('false'),
        { timeout: CANVAS_TIMEOUT },
      )

      // …and nothing about the camera or the selection moved with it.
      expect(canvas.getAttribute('data-fit-view-count')).toBe('1')
      expect(viewportTransform()).toBe(transformBefore)
      expect(useUiStore.getState().camera).toEqual(cameraBefore)
      expect(useUiStore.getState().selectedComponentId).toBe('platform.db')
      expect(screen.getByTestId('canvas-node-platform.db')).toHaveAttribute(
        'data-selected',
        'true',
      )
    },
    CANVAS_TIMEOUT,
  )

  it(
    'fits the view again only when the user asks for it',
    async () => {
      const user = userEvent.setup()
      renderCanvas()
      const canvas = await waitForCanvas()

      expect(canvas.getAttribute('data-fit-view-count')).toBe('1')
      await user.click(screen.getByTestId('canvas-fit-view'))
      expect(canvas.getAttribute('data-fit-view-count')).toBe('2')
    },
    CANVAS_TIMEOUT,
  )

  it(
    'folds both panes, keeps the URL context and does not refit on a later live event',
    async () => {
      const user = userEvent.setup()
      const { queryClient, publish } = renderCanvas(
        `${WORKSPACE_URL}?component=platform.db`,
      )
      const canvas = await waitForCanvas()
      const previousLayout = {
        'workspace-left': 23,
        'workspace-center': 47,
        'workspace-right': 30,
      }
      useUiStore.setState({
        layout: previousLayout,
        leftCollapsed: true,
        rightCollapsed: false,
      })

      await user.click(screen.getByTestId('canvas-toggle-architecture-focus'))
      await waitFor(() => expect(useUiStore.getState().architectureFocus).toBe(true))
      expect(useUiStore.getState()).toMatchObject({
        leftCollapsed: true,
        rightCollapsed: true,
        layout: previousLayout,
        selectedComponentId: 'platform.db',
      })
      await waitFor(() => expect(canvas).toHaveAttribute('data-fit-view-count', '2'))

      const cameraAfterFocus = useUiStore.getState().camera
      const fitCountAfterFocus = canvas.getAttribute('data-fit-view-count')
      publish(grownArchitectureResponse)
      await act(async () => {
        applyLiveEvent(
          queryClient,
          streamedEvent('architecture.snapshot_published', {
            snapshotId: 'snapshot-after-architecture-focus',
            components: grownArchitectureResponse.components,
            relationships: grownArchitectureResponse.relationships,
          }),
        )
      })
      await waitFor(() => expect(canvas).toHaveAttribute('data-layouting', 'false'))
      expect(useUiStore.getState().camera).toEqual(cameraAfterFocus)
      expect(canvas.getAttribute('data-fit-view-count')).toBe(fitCountAfterFocus)
      expect(useUiStore.getState().selectedComponentId).toBe('platform.db')

      await user.click(screen.getByTestId('canvas-toggle-architecture-focus'))
      await waitFor(() => expect(useUiStore.getState().architectureFocus).toBe(false))
      await waitFor(() => expect(canvas).toHaveAttribute('data-fit-view-count', '3'))
      expect(useUiStore.getState()).toMatchObject({
        layout: previousLayout,
        leftCollapsed: true,
        rightCollapsed: false,
      })
    },
    CANVAS_TIMEOUT,
  )
})

describe('architecture canvas — temporary node positions', () => {
  it(
    'keeps a dragged position out of the server state and out of the model',
    async () => {
      const { queryClient } = renderCanvas()
      await waitForCanvas()

      const cached = () =>
        queryClient.getQueryData<ArchitectureResponse>(queryKeys.architecture(PROJECT_ID))
      const before = structuredClone(cached())
      expect(before?.components).toHaveLength(NESTED_COMPONENTS.length)

      // What `onNodeDragStop` does: local UI state, nothing else.
      act(() => {
        useUiStore.getState().setNodePosition('external.payments', { x: 1234, y: 567 })
      })

      expect(useUiStore.getState().nodePositions).toEqual({
        'external.payments': { x: 1234, y: 567 },
      })
      // It really moves on screen…
      await waitFor(() =>
        expect(
          document.querySelector<HTMLElement>(
            '.react-flow__node[data-id="external.payments"]',
          )?.style.transform,
        ).toBe('translate(1234px,567px)'),
      )
      // The cached read model is byte-for-byte what the API returned.
      expect(cached()).toEqual(before)
      expect(JSON.stringify(cached())).not.toContain('1234')

      // A refetch brings the reported model back untouched — a drag can never
      // be mistaken for a domain change.
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: queryKeys.architecture(PROJECT_ID) })
      })
      expect(cached()).toEqual(before)

      // The drag is also not persisted: only layout-ish UI state is.
      const persisted = JSON.parse(localStorage.getItem('visualise-ai.ui') ?? '{}')
      expect(JSON.stringify(persisted)).not.toContain('nodePositions')

      // And it can be undone without touching the model.
      const reset = await screen.findByTestId('canvas-reset-positions')
      act(() => reset.click())
      expect(useUiStore.getState().nodePositions).toEqual({})
      expect(cached()).toEqual(before)
      await waitFor(() =>
        expect(
          document.querySelector<HTMLElement>(
            '.react-flow__node[data-id="external.payments"]',
          )?.style.transform,
        ).not.toBe('translate(1234px,567px)'),
      )
    },
    CANVAS_TIMEOUT,
  )
})
