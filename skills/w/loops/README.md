# w/loops — Loop map (Layer 2)

> **Loops** are the pieces the **AI runs whole** to produce deliverables and orchestrate the work. A `/w:…` command (Layer 1) starts them and, from there, **the AI drives them**, not the user.
>
> Siblings: `../commands/` (Layer 1, `/w:…` commands) · `/w:export-scripts` (SQL consolidation) · `../roles/` (overview orientation).

---

## What a loop is

A loop is an **operating manual** that teaches the AI *how to iterate* until it produces a deliverable. **It is not invocable by name** as a standalone skill — its file is deliberately named `LOOP.md`, **not** `SKILL.md`, so no harness indexes it as a user-facing skill (several scan skill roots recursively): it is the body of its `/w:…` command, which **loads it by reading `<loop>/LOOP.md`** and executes it inline.

The 5 loops run the same **common engine**, whose canon lives in [`CHASSIS.md`](CHASSIS.md): persistent objective + verification-first, gap-driven convergent, the document as the only record, inline research, structured-choice + optional `flow` control (`Compactar`/`Cerrar`), compact/resume, the document as the live record, convergence gate and the `docs/` boundary. Each loop is an **heir**: its `## Inherits` orders the chassis read before its deltas, except `quick-loop`, whose ten rules stand alone and load the chassis only under its `engine` signal.

## Loops and their flow

| Loop (`name:`) | Flow | Started by | Reads | Writes |
|---|---|---|---|---|
| [`spec-refine-loop`](spec-refine-loop/LOOP.md) | SPEC | `/w:spec-refine` | `docs/specs/NNN-spec*.md` (the spec itself) | `docs/specs/NNN-spec-<slug>.md` (in place) **and, with confirmation, sibling specs** (accepted split) **or one replacement spec** (`Crear una nueva spec`) |
| [`plan-new-loop`](plan-new-loop/LOOP.md) | PLAN | `/w:plan-new` | `docs/specs/NNN-spec-*.md` | `docs/plans/PPP-plan-<slug>.md`, **or N sibling plans** (accepted split) |
| [`plan-refine-loop`](plan-refine-loop/LOOP.md) | PLAN | `/w:plan-refine` *(aux, optional)* | `docs/plans/PPP-plan-*.md` (the plan itself) | `docs/plans/PPP-plan-<slug>.md` (in place) **plus the extracted sibling plans** (accepted split) |
| [`plan-exec-loop`](plan-exec-loop/LOOP.md) | PLAN | `/w:plan-exec` | `docs/plans/PPP-plan-*.md` | `docs/plans/PPP-plan-<slug>.md` (update) and the deliverables its work produces |
| [`quick-loop`](quick-loop/LOOP.md) | QUICK | `/w:quick` | — (prompt) | edits code; git is its record; in `docs/` only SQL drafts |

> `/w:spec-new` has no loop (single-pass). Hence **6 commands / 5 loops**.

> **A single run may write several documents.** Splitting, and replacing by a new spec, produce more than one file — always **inside the same flow's folder**, always **after confirmation**, never in another `docs/` zone: the `docs/` boundary below bounds *where* a loop writes, not *how many* files it writes there. `Reformular esta spec` is the counter-case: a replacement that creates nothing and edits the same file in place.

### `docs/` boundary (hard rule)

Every loop writes its own flow's doc (SPEC→`docs/specs` · PLAN→`docs/plans` plus the deliverables its work produces · QUICK→only SQL drafts in `docs/scripts/pendientes/`); `/w:export-scripts` consolidates the SQL later. Canon: [`CHASSIS.md`](CHASSIS.md) § *docs/ boundary*.

## Schema of each loop file

| Field | Description |
|---|---|
| `## Flow` | Which flow it belongs to (SPEC · PLAN · QUICK) |
| `## Layer` | Always 2 (the AI runs it whole) |
| `## Started by` | The `/w:…` command that starts it (resumable) |
| `## Reads` | Input document(s) |
| `## Writes` | Output document(s) (`generate` / `read-update`) |
| `## Sequence` | The loop's pseudocode |
| `## Convergence / exit` | When it stops |

The loops are heirs: they use `## Inherits` (a one-line reference to [`CHASSIS.md`](CHASSIS.md), read **always before** the deltas, or under a signal in `quick-loop`) + their own sections. `quick-loop` keeps only `## Flow`, `## Inherits` and its rules.

## Chassis / heirs

The **engine lives in [`CHASSIS.md`](CHASSIS.md)** (a referenced doc, not a skill); the 5 loops inherit it, `quick-loop` under a signal. It is never a binding. Additional assistance comes from the host when available.

## Orientation and ambient help

Only aw-owned roles resolve through `.workflow/skills.toml`. External help is ambient; it is not a prerequisite, binding or gate proof. See [../roles/README.md](../roles/README.md).

## Index

- [`CHASSIS.md`](CHASSIS.md) — the common engine of the 5 loops (referenced doc; not a skill)
- [`CODE-POLICIES.md`](CODE-POLICIES.md) — the code-editing loop policies (loaded only by plan-exec and quick)
- [`spec-refine-loop/LOOP.md`](spec-refine-loop/LOOP.md)
- [`plan-new-loop/LOOP.md`](plan-new-loop/LOOP.md)
- [`plan-refine-loop/LOOP.md`](plan-refine-loop/LOOP.md) — aux, optional (refines the plan in place)
- [`plan-exec-loop/LOOP.md`](plan-exec-loop/LOOP.md)
- [`quick-loop/LOOP.md`](quick-loop/LOOP.md)
