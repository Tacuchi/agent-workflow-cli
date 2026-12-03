# CHASSIS — the loop engine

The common engine of the loops; heirs read it before their deltas.

## Heirs

- [`spec-refine-loop`](spec-refine-loop/LOOP.md)
- [`plan-new-loop`](plan-new-loop/LOOP.md)
- [`plan-refine-loop`](plan-refine-loop/LOOP.md)
- [`plan-exec-loop`](plan-exec-loop/LOOP.md)
- [`quick-loop`](quick-loop/LOOP.md), under its `engine` signal

> **How:** `aw flow read` says where the document stands and `aw flow save` writes it in one call. Commits, batch closes and the `docs/` boundary are the CLI's (`aw flow --help`). Write JSON payloads with the file tool and redirect the file to stdin.

## Persistent objective

A loop fulfills its document's objective until its convergence gate confirms it. The document is the record: a new prompt, a compaction or a crash resumes from its state, boxes and next step plus `git status` of its sources (`aw resume`).

## Verification-first

The done-condition is seeded **before** executing, as falsifiable criteria in the document: runnable tests for code (red → green → refactor); a rubric for a SQL script, a spec, a plan, or an analysis the person ratifies. A chore's check is "existing tests stay green". An unresolvable criterion closes `inconclusive` and the loop degrades, never iterating against a fake target. A closing criterion runs in the acquired checkout; a deployed product is context, never a done-condition.

**Gate integrity.** Never loosen a criterion, weaken or skip a test, or patch the test instead of the cause. A real blocker is reported in `Open questions`. Only command output counts.

**Checks before reviewers.** First what runs: code compiles and then runs (`CODE-POLICIES.md` § *Validation order*); a document passes the CLI's checks. Reviewers come last, on request: the host names the cases, asks the person, and runs at most **2** agents, each on **one** named case. Declined or not offered, the run closes on its checks.

**Minimality (anti-over-engineering).** Passing the criteria is **necessary, not sufficient**: the gate also rejects a deliverable heavier than its criteria require. Does each part need to exist? Is it already there? Could it be smaller? Minimality never cuts correctness, trust-boundary validation, security or accessibility.

## The document as the live record

The document is written as the work happens and updated in place, keeping its `##` headings. Logs and reasoning stay in the conversation. Each heir detects gaps, resolves the next one, and repeats until none is left; one open question at a time, never more than three.

## Ask-vs-research rule

Already **established in this conversation** → adopt it (`adopted` module) · answerable by **reading** → research, autonomously · answerable only by **RUNNING a small experiment** → a probe (`probe` module) · dependent on **what the person wants** → ask.

## Research

Research is autonomous and stays in the conversation: the hub, its sources and DB MCPs (the `db` module first). Inconclusive research closes `inconclusive` and degrades the gap to a question or to `## Open questions`.

**Subagents — admitted per stage.** Only three cases inside a run: parallel research in `spec-refine`, `plan-new` and `plan-refine`; implementing independent units in `plan-exec` and `quick`; the targeted review the person accepted.
Research and implementation fan out only with **three or more independent** parts, at most **3** at a time. Independent means none uses another's result or writes what another writes; dependent units run in sequence.
Everything else stays in the main thread: drafting, deciding, asking, shaping phases, persisting, updating state, resuming, integrating, committing and a document loop's closing verification. Capture (`spec-new`) launches none unless the person asks.
A default, not a cage: the host may depart from it saying so, but never launches reviewers the person did not accept, whatever its mode or skills order; a host without subagents runs the same cases inline.

## Structured-choice (design & batching)

At most 3 content questions. Each option is a short semantic label + one functional sentence (outcome/trade-off or simple example), never a positional code; the recommended one comes first, from research. Use the richest binding in [`HARNESS.md`](../harness/HARNESS.md), else labeled markdown; never truncate or merge candidates, carry the overflow instead.

- **Flow control, optional:** under a native ceiling, leave one question slot for the optional `flow` control (`Compactar`/`Cerrar`) when it helps, such as under context pressure or at a long boundary. Silence means continue.
- **Text fallback:** answer by label; `Aceptar recomendaciones` accepts all first options. Never require composite coordinates such as `1A, 2A, 3A`.

Canonical labels stay verbatim; other text follows [`SKILL.md`](../SKILL.md) § *Language policy*.

## Compact / resume

Re-running the flow's command over the same input continues from the document's state plus `git status`. Before compacting, keep the next step current; resume with `aw resume`.

## Convergence / exit

No material gaps → the read-only convergence gate. The report gives the proven state with evidence, any block with its cause, and one next human action only if pending. Unrun validation is no proof.

## docs/ boundary

A loop writes its flow's document and the deliverables its work produces under `docs/`, numbered by `aw next-number`; SQL goes to `docs/scripts/pendientes/<trabajo>/` for `/w:export-scripts`. Reusable tooling follows the `docs/tools` contract.

## Conditional modules

`adopted` → [`../modules/ADOPTED-CONTEXT.md`](../modules/ADOPTED-CONTEXT.md) · `probe` → [`../modules/PROBE.md`](../modules/PROBE.md) · `db` → [`../modules/DB-RESEARCH-RULE.md`](../modules/DB-RESEARCH-RULE.md)

## Reference resolution

Relative references resolve in the `w/` tree, or in a sibling skill `w-<command>/` on hosts without a commands dir. `aw context plan` returns absolute paths.
