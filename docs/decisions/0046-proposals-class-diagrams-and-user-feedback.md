# ADR 0046: Proposals, class diagrams and a feedback channel to the agent

- **Status:** accepted
- **Date:** 2027-01-01
- **Amends:** [0029](0029-model-view-and-mcp-contract.md) ("no approval or
  proposal-to-apply workflow") and the product boundary "observe only"

## Context

An agent could only show an architecture change by applying it: every model
mutation takes effect immediately. There was no way to present an idea, no
detail below components and relationships, and no way to answer the agent.
The goal is now to *challenge* a proposal before anything is built.

## Decision

**A proposal is a document beside the model.** `proposal.saved` and
`proposal.removed` are events of the project's log. They carry ordinary model
operations, notes on elements and up to 20 class diagrams. They never advance
`modelRevision` and never touch components or relationships. The operations are
checked with the same code as a real mutation. If the model moves on, the
proposal stays readable and reports which operations no longer fit.

**Class diagrams belong to the proposal, not to the model.** They contain
classes, attributes, methods and the six UML relations, each with a stable ID
and an optional `add`/`modify`/`remove` mark. The applied model stays at
component level: keeping every class current would require repository access,
which this product does not have.

**The impact chain is calculated, not reported.** The page follows the reported
relationships from everything a proposal changes to whatever uses it, then to the
users of those, step by step. Using a container counts as using its content; each
component appears once, at its shortest distance. The agent adds its reasoning as
a note on the affected component. The chain shows what *may* be affected: it is
only as complete as the reported model.

**Users answer at any point.** A comment thread is anchored to the proposal, a
component, a relationship, a diagram, a class, a member or a class relation. A
review closes the round with a decision. The agent reads both through
`visualise_proposal_feedback_read`, optionally waiting up to 30 seconds, and
answers with `visualise_proposal_feedback_reply`. Only the user resolves a
thread. The tool descriptions tell the agent to keep waiting until the user
decides and then to continue without another confirmation. The server cannot wake
an agent that has ended its turn. A new proposal revision asks for a new decision; threads remain and
report when their point is gone.

**An agent can record a decision the user gave in chat** (added 2027-01-02).
Otherwise the proposal would keep waiting although the user has answered.
`visualise_proposal_decide` creates an ordinary review that also names the run and
the agent and quotes the user; the cockpit shows this origin. The server cannot
verify that the user really said it. We accept that: nothing is applied by a
decision, and the user sees the record and can decide again. Removing the
proposal instead would lose the decision and retire its ID.

**Feedback is stored beside the event log.** The log is the record of what
*agents reported*, and every event names a run and an agent. A user comment has
neither. Feedback therefore has its own tables and its own `feedbackRevision`.

**The page polls feedback every three seconds while a proposal is open.** The
live stream is a replay of the event log. Carrying records outside the log would
need a second position space in its resume protocol. Proposals themselves are
events and arrive live.

## Consequences

- The cockpit sends something for the first time. It still does not start, stop
  or steer an agent: the agent decides when it reads feedback and what it does.
- **Accepting does not apply anything.** The agent implements an accepted
  proposal and reports the result with `visualise_model_mutate`. An automatic
  "apply" would claim that code changed when only a picture did.
- There is still no authentication. Anyone who can reach the port can comment,
  and comments reach an agent as input. This makes the
  [trust boundary](../security-and-boundaries.md) more important, not less.
  Writes require `application/json`, so a foreign website cannot submit them
  with a plain form.
- Losing the log and keeping the feedback, or the reverse, is possible only with
  a partial database restore. Back up the database as a whole.
- `visualise_view_render` still renders saved views only, not proposals.
