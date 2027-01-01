import { describe, expect, it } from 'vitest'

import { layoutClassDiagram, type PlacedClass } from './classDiagramLayout'
import { proposalResponse } from './fixtures'

const diagram = proposalResponse.proposal.diagrams[0]!
const overlaps = (a: PlacedClass, b: PlacedClass) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

describe('layoutClassDiagram', () => {
  it('places the supertype above its implementation and keeps the reported direction', async () => {
    const { classes, relations } = await layoutClassDiagram(diagram, (one) => one.kind)
    expect(classes.strategy!.y + classes.strategy!.height).toBeLessThan(classes.flat!.y)
    const points = relations.is!.points
    expect(points[0]!.y).toBeCloseTo(classes.flat!.y)
    expect(points.at(-1)!.y).toBeCloseTo(classes.strategy!.y + classes.strategy!.height)
  })

  it('leaves classes and relation labels free of each other', async () => {
    const { classes, relations } = await layoutClassDiagram(diagram, (one) => one.kind)
    const boxes = [...Object.values(classes), ...Object.values(relations).map((one) => one.label)]
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(overlaps(a, b)).toBe(false)))
    expect(relations.uses!.targetMultiplicity).not.toBeNull()
  })

  it('does not depend on the order in which an agent lists the parts', async () => {
    const reversed = { ...diagram, classes: [...diagram.classes].reverse(), relations: [...diagram.relations].reverse() }
    expect(await layoutClassDiagram(reversed, (one) => one.kind)).toEqual(
      await layoutClassDiagram(diagram, (one) => one.kind),
    )
  })
})
