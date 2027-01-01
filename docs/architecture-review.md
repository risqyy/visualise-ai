# Architecture review

State: 1 January 2027, `develop` at `3641fda` plus the proposal feature
([ADR 0046](decisions/0046-proposals-class-diagrams-and-user-feedback.md)).
Based on reading the code and running the test suites. Nothing was load-tested, so
performance findings describe what the code does, not measured delays.

## Verdict

The foundation is sound and worth building on. One contract drives both write
paths, every write is atomic and idempotent, and the tests are unusually
thorough. The main risks are two oversized files, reads and writes that always
handle the whole model, and missing authentication now that users write too.

## Structure

```
agent ──MCP /mcp──┐                        ┌── event log + projections ──┐
agent ──REST──────┼─► ingest (contract) ──►│   PostgreSQL, one tx         │──► SSE
                  │                        └──────────────────────────────┘     │
user ──feedback───┴─► store/feedback ──► own tables                              ▼
                        ▲                                      React cockpit (read API)
agent ◄─ feedback_read ─┘
```

| Part | Responsibility |
| --- | --- |
| `api/` | The contract. OpenAPI, tool catalogue and generated copies with drift checks |
| `backend/` | Go: validation, event log, projections, read API, SSE, MCP, PNG rendering |
| `frontend/` | React: workspace, canvas, proposals |
| `simulator/`, `e2e/` | Reproducible demo data and acceptance against the real stack |

## What is good

- **Contract first.** Types, validators and MCP schemas are generated, and the
  pipeline fails on drift.
- **One write path.** REST and MCP both end in `ingest.Service`, so rules cannot
  diverge.
- **Consistent writes.** Event, projections and revisions share one transaction;
  a retry returns the original receipt.
- **Consistent reads.** Composite answers come from one repeatable-read snapshot.
- **Small attack surface.** Only Nginx is published, and agent Markdown is
  sanitised with an allowlist.
- **Traceable decisions.** The ADRs explain why, not only what.

## Findings

Ordered by how soon they will hurt.

### High

1. **No authentication, although users now write.** Anyone who can reach the port
   can comment, and an agent acts on comments. Acceptable on a private machine.
   Before shared use, put authentication in front of Nginx or add it to the API.
2. **`ArchitectureCanvas.tsx` has 2,142 lines.** Camera, selection, keyboard
   navigation, search, toolbar and rendering share one component
   (`frontend/src/canvas/ArchitectureCanvas.tsx`). Every canvas change risks the
   others. Extract the camera and the toolbar first; both already have tests.
3. **Every model write costs the whole model.** *Mostly fixed after the review.*
   `finishModelWrite` (`backend/internal/store/model.go`) issued one insert per
   element, including unchanged ones: renaming one component took 217 statements
   in a model of 201 components, and now takes the same number as in a model of
   one. Still open: a write loads the whole graph three times, two queries each.

### Medium

4. **Lists load everything, then cut a page.** Views, proposals and the model are
   read completely before paging (`backend/internal/readapi/views.go`,
   `backend/internal/mcptools/reads.go`). Their cursors are tied to the project
   position, so any event makes the next page stale while agents are active.
5. **Paging depends on the database collation.** *Fixed after the review.* Views
   and the MCP project list were sorted by PostgreSQL, but the page start is found
   with a byte-wise search in Go. With a linguistic collation entries were skipped.
   All lists paged this way are now sorted in Go.
6. **Schema changes rely on GORM AutoMigrate.** It cannot rename, drop or convert
   columns and has no way back. Introduce versioned migrations before the first
   change that needs one.
7. **The event log only grows.** There is no retention and no command to rebuild
   projections from the log, although the design would allow it.
8. **Exactly one backend instance.** The SSE broker is in-process. This is a
   documented choice; PostgreSQL `LISTEN/NOTIFY` would lift it.

### Low

9. `projector.go` (951 lines) handles all event types in one file; split by domain.
10. `main.go` builds the ingestion service twice, each compiling the contract.
11. Two cursor formats exist: signed in MCP, unsigned in REST.
12. View resolution is implemented in Go and TypeScript. Shared fixtures keep them
    equal, but every rule is written twice.
13. `engine.Group(APIPrefix)` in `backend/internal/httpapi/router.go:60` has no
    effect, and `integer()` in `backend/internal/mcptools/tools.go:313` parses a
    number by decoding a fabricated mutation.
14. Two ADRs carry the number 0023, and `main` is 17 commits behind `develop`.

## Recommended order

1. Finding 2, before the next larger canvas feature.
2. Findings 1 and 6, before anyone outside one machine uses the system.

Findings 3 and 5 were addressed right after the review; the others are open.
