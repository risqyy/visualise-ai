# ADR 0047: Fixed workspace rows and stronger contrast

- **Status:** accepted
- **Date:** 2027-01-01
- **Builds on:** [0015](0015-desktop-viewport-and-absolute-pane-minimums.md),
  [0016](0016-agent-pane-density-and-disclosure.md)

## Context

The pane headers had different heights, and the architecture header wrapped its
counters into a second row, so the canvas moved when a number changed. Borders
of panes and components were barely visible, and secondary text was dim.

## Decision

The visual language stays: the same graphite ramp, state colours, type and
components. What changes is how strictly it is applied.

- Every pane starts with one 40 px title row. Title and subject share a line.
- Above the canvas there is one context row: what is shown on the left, how much
  of it on the right. Counts are text with tabular figures, not pills.
- The row may grow only where the pane is too narrow for both halves. Below that
  width, the change counters keep icon and number, and the legend button its icon.
- Borders use `--graphite-700`, component outlines `--graphite-600`, secondary
  text the new step `--graphite-300`.
- Legends have a fixed label column, so both rows align.
- The class diagram is laid out automatically and cannot be rearranged. Everyone
  discussing it sees the same picture.

## Consequences

Colour still means a phase of work and is never the only channel. Diagram changes
use the "planned" colour together with the marks `+`, `~` and `−`.
