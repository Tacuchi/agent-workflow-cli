---
name: plan-exec-loop
description: >-
  Executes a plan (docs/plans/PPP-plan-<slug>.md) as a living doc: infers
  batches, edits code, then validates and commits each batch. Started by
  /w:plan-exec.
---

# plan-exec-loop

> **Heir** of the chassis: only the execution deltas (code, DB, git) live here.

## Flow
PLAN — Layer 2, started by `/w:plan-exec`. **Resumable** from the plan's `> Estado:`, phase states, boxes and `> Próximo paso:` (`aw flow read --flow plan-exec --doc <plan>`); nothing else is stored.

## Reads and writes
Reads the plan **and its source spec** (from its `> Derived from`, else one in `## Origin`; none if `> Standalone:`). Writes the living plan and its deliverables under `docs/`. Proof comes from the acquired checkout only.

## Inherits

Read **[`../CHASSIS.md`](../CHASSIS.md)** — the loop's **full engine** — **and** **[`../CODE-POLICIES.md`](../CODE-POLICIES.md)** — the *code-editing loop policies* — **always before** these deltas. *(If `../` does not resolve: same names next to this file — global layout rule, chassis § Reference resolution.)*

The batch contract is [`PLAN-EXECUTION-BATCHES`](../../modules/PLAN-EXECUTION-BATCHES.md).

## Entry gate — executability

This is § *Entry gate — executability*; once the shape exists, plan-refine is auxiliary, not mandatory.

1. `aw plan lint` reports no violation;
2. every phase has its `> Estado:` line, `Resultado`, `Condición de salida` and `Validación de fase`;
3. the primary proof of the first `pendiente` phase is a checkout command or inspection;
4. no structural contradiction, and no deployed product, host or remote URL as a validation or exit condition;
5. if temporary behavior exists, its boundary and retirement phase are identifiable.

A **minor gap** is normalized in place with consent, adding no scope; a **structural gap** hands off to [`plan-refine-loop`](../plan-refine-loop/LOOP.md).

> **A missing `Límite de simulación` is a gap only when there is something to simulate.** Likewise every conditional block.

> The gate reads the canonical contract in [`plan-new-loop`](../plan-new-loop/LOOP.md) § *Phase contract (canonical)*; execution never redefines it. The state is a line of its own (`> Estado: <value>`); written any other way it reads as `pendiente`.

## Delta 1 — Execution-unit cycle

- Walk the `### Fn` blocks under `## Tasks` in dependency order; infer the effective batches first.
- Per batch and source, take its unit (CODE-POLICIES). Implement every phase, compiling after each change; skip tasks already `- [x]`.
- A phase reaches `> Estado: validada` only with its proof run and passed, its exit condition true and the batch's checks green; never because its boxes are ticked.
- `bloqueada` = stopped on a live checkout blocker; a proof that cannot run stays `bloqueada`. A script awaiting real application is a handoff, not a blocker.
- **A blocker without a reason is not a blocker (hard rule).** `bloqueada` always comes with its `> Bloqueo:` line (the runtime tolerates a legacy `blocker: null`; this loop never writes one), and `> Próximo paso:` names **the action that unblocks it**.
- **Plan-doc residue (hard rule):** execution writes only box flips, phase `> Estado:` and `> Bloqueo:`, deferrals in `## Open questions`, at most five evidence lines per batch, and the title-level `> Estado:`, `> Cierre:` and `> Assurance:`.
- `aw flow close-batch` writes them at the batch close, with the commit hashes.

> **Legacy plans degrade safely:** a missing line reads `pendiente`; missing batches are inferred at run time; neither is back-filled.

## Deviation gate

Local change, go on; contract or promise, stop and say so.

- **Local decision — continue.** A name, a helper, internal layout, imports, a fix needed to compile, one extra focused test.
- **Composable decision — note and continue.** Same promise, another route, four closures held: [`../../modules/DECISION-NOTES.md`](../../modules/DECISION-NOTES.md). The CLI **derives** each `S{NNN}/AC-nn`; a criterion the spec does not state is refused (`CONTRACT_ASSERTION_ABSENT`).
- **Structural — return to `plan-refine`.** A public contract, an input or output, the participating components, the phase order, the simulation boundary, a phase already `validada`, or a large change of scope.
- **Functional — return to `spec-refine`.** The expected result, the scope, a business rule, the actor, or a criterion's outcome.

On a return the phase keeps its real state, and the diagnosis and evidence travel with the handoff.

## Delta 2 — Git

Per CODE-POLICIES: one unit per batch and source, one approved commit per changed source.

## Delta 4 — Validation

- The primary proof is the phase's `Validación de fase`; add focused or risk tests only where a layer carries its own rules or risk. A `continuous` batch runs them at its close, in phase order, then the plan's `## Validations`.
- Over-testing (`overtest`) is a finding to fix or justify, never an automatic rejection. A failed validation sends the phase back.
- SQL is validated against a fixture or ephemeral database; its real application is an optional handoff.
- **Final validation**: per code source, its build and tests from `## Validations` or the source's pipeline, each with real output; a missing command leaves the gate open.

## Delta 5 — Review

**Review is recorded, not imposed.** `review-findings` records each batch's review: by default `reviewer.kind: "none"`. The targeted review is offered **once**, at the last batch close, once its checks are green: the host names the cases, asks the person, and runs at most 2 agents, each on one case. When the person asks for a review, the reviewer is never the diff's author.

## Delta 6 — Completion

- Every phase `validada` is **not** the plan closed: keep `> Estado: in-progress` and never write `done` from the counters.
- Every phase `validada`, final validation green and every unit integrated (CODE-POLICIES) → `aw flow finish` writes `> Estado: done` and `> Cierre:`; `> Assurance:` stays optional. Position distinguishes title from phase states.
- **Legacy status line, migrated on write.** `open` or a suffixed state is normalized by `aw hub migrate`.

## Convergence / exit

`aw flow finish` is convergence; a structural or functional deviation exits without it. Leaving keeps the plan and units as they are; `aw resume` finds them.

## Conditional modules

- `probe` — probe (PoC) tasks → `../../modules/EXEC-PROBE-TASKS.md`
- `db` — the DB policy → `../../modules/EXEC-DB-POLICY.md`
