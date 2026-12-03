# PLAN execution batches

The single contract for grouping PLAN phases into execution units. `plan-new` and `plan-refine` declare the intended units; `plan-exec` infers them again from live state.

## Plan interface

Every new or refined plan carries this core section after `## Tasks`:

```markdown
## Execution batches

- B1 · continuous · F1-F3
- B2 · isolated · F4
```

Rows use sequential `B1..Bn` ids and form a complete, disjoint phase partition in order. A batch contains consecutive phases and uses one of two modes:

- `continuous` — implement every phase first, compiling after each change; validate the combined diff at batch close; then make one commit per changed Git source.
- `isolated` — the traditional cycle for one phase, with the same close as any batch.

## Inference

Choose the maximal consecutive `continuous` ranges: a range stays eligible while nothing observable breaks it (a phase result that shapes a later one, a blocker or handoff between phases, a required recovery boundary). Anything else is `isolated`; if every phase is eligible, the whole plan is one batch. It is an inference from facts, not a preference question.

Before editing, `plan-exec` repeats it over pending phases with the live dependencies, branches, working trees and blockers: current evidence wins over the declared partition, and any difference is said in the report. A plan without `## Execution batches` is valid; execution infers its batches and does not add the section.

## Continuous cycle

The batch, not the phase, is the execution boundary: implementation runs straight through, and every proof, check, review and state flip happens once at its close. Task boxes and phase states keep it resumable. A real blocker or a structural or functional deviation stops at once: no unproven phase becomes `validada`, the combined changes stay uncommitted, and the unblocking action goes to the plan's `> Próximo paso:`.

## Git at close

A green batch shows one message and exact paths per changed source; once the person approves, `aw flow commit` makes each commit. No paths, no commit. An unrun check is never green.
