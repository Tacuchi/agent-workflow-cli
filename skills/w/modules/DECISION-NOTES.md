# Decision notes — the composable exit of the deviation gate

Loaded under the `note` signal: a divergence found while implementing keeps the functional lineage and may be reconciled forward as a decision note instead of returning to a refine.

## Composable exit

### Eligibility

**Eligibility is closure, never size.** The composable exit opens only when the four close: the
divergence stays in the **same functional lineage**; its **intent is settled**, so nothing further has
to be elicited; its **transitive impact can be enumerated**, every consumer nameable; and its
**result can be sealed and recovered**, so an identical retry gives the same outcome and a failure
leaves nothing half-written. Counts of criteria, phases or repositories are reported and decide
nothing.

The note amends how the promise is met without changing who promised it; the spec and the plan stay
byte-exact. A **standalone** plan has no chain to add a note to: its decision stays in the batch
evidence and the final report. Which exit the run takes is the person's; the CLI counts the closures
and raises the choice.

> **How an affirmation is addressed:** a note names the criteria it amends as `S{NNN}/AC-nn` — `NNN`
> from the spec file's number, `AC-nn` the label in the spec's checklist. A note amending a criterion
> the spec does not state is refused with `CONTRACT_ASSERTION_ABSENT`; the exit is `spec-refine`.

### Obligations — the two classes, and how each one is settled

A note may leave work behind, and it declares **which of two classes** each piece is. A
**compensation** is work this lineage owes: it holds the plan's
closure shut until it is settled. A
**handoff** is work somebody outside the run took on: it stays listed, it stays visible after the plan
closes, and it blocks nothing — a run that cannot discharge it could never close.

The class is the agent's to state while drafting the note, and the person sees it in the sealed
preview before registering it; a new note leaving work without saying which class is refused. A note
published before the class existed is read tolerantly — an undeclared obligation is a **compensation**
unless the plan itself enumerates that exact work as a handoff — and every surface marks that as a
reading somebody supplied, never as the note's own word. The class is revocable: the
settlement boundary may declare a live compensation a handoff after all. So **when in doubt,
compensation** — the only error a later boundary still catches.

Settling one is publishing a note that **supersedes** the one carrying it without carrying it forward;
there is no second ledger of discharged obligations. The closure does this by itself: between the last `batch-close` and
the final validation the run declares, per compensation, whether it is done and with what evidence,
and the CLI derives and publishes the settlement note. A compensation still pending leaves that
boundary open with an executable action and costs the run no attempt. With **no** open run, the exit is `aw doc settle`: it lists what is owed, previews the
note, and publishes it against an approval.

**The split between scaffolding and content**, in three lines. A gap with a **single** reading is
repaired by the run itself, and the repair is recorded. A gap with **more than one** reading is asked
**once for all of them**, with the run's own reading offered as the recommendation. Everything else
is **content**, and content is the person's.

### Examples

| Finding | Exit |
|---|---|
| Rename a helper · test for a local risk | continue, no note |
| Same promise, different route, four closures held | continue with a note |
| Change the public DTO · add a repository · move the simulation · reorder phases | `plan-refine` |
| Add a functional rule · move the outcome a criterion promises | `spec-refine` |
| Does not compose against this lineage at all | a spec of its own |
