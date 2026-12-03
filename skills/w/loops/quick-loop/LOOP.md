---
name: quick-loop
description: >-
  The aw lightweight shortcut: solves a scoped task (fix, small tweak) straight
  from the prompt with minimal ceremony and one commit. Git is its only
  record; in docs/ it writes only SQL drafts. An entry size gate and LIVE
  escalation to SPEC (PLAN stays deferred) when the task exceeds a quick.
  Started by /w:quick; resumable from git status.
---

# quick-loop

Ten rules, not a procedure. The CLI already enforces the commit, the `docs/` boundary and the gate threshold; these rules carry only the judgment.

## Flow
QUICK — Layer 2, started by `/w:quick`. It is **resumable**: an interrupted quick is the `git status` of its sources, and resuming is reading that state.

## Inherits

The engine and the code policies load only under the `engine` signal: [`../CHASSIS.md`](../CHASSIS.md) and [`../CODE-POLICIES.md`](../CODE-POLICIES.md). A scoped task needs only the rules below.

## Rules

1. **Adopt, never re-derive.** What this conversation already settled is input. Research by reading; ask only what the person alone decides.
2. **Size gate first.** Weigh the signals before any work: architecture to decide, two or more sources, several deliverables, a feature- or refactor-sized change, requirements that need elicitation. Two or more → ask with a structured-choice: `Cambiar a SPEC` *(recommended)* · `Seguir en quick` · `Recortar alcance`. A signal the adopted context resolves does not count, and a resume never re-fires the gate. `Recortar alcance` proposes the sub-task that fits and reports the rest as possible `/w:spec-new` work.
3. **Declare the check before the work.** Code: it compiles, then one test (bug repro, then fix) or "existing build, lint and tests stay green" for a chore. Analysis or design: a short falsifiable rubric the person ratifies. Only the check's real output counts; never loosen it to pass.
4. **Preview the fix.** Files, intent and expected diff, one line when trivial. Above the gate's threshold the person approves it (`Ejecutar tal cual` · `Ajustar el enfoque` · `Escalar a spec`); below it, go on.
5. **Minimal change on a verified branch.** `aw check-branch` per source before editing. To isolate the task, `aw flow unit --quick <slug> --source <alias> [--from <ref>]` creates or finds its worktree. Reuse before adding; no speculative code.
6. **Local change, go on; contract or promise, stop and say so.** A name, a helper, an import or a fix needed to compile is yours. A public contract, a participating component or what the product promises stops the task: report it and offer escalation (rule 9).
7. **Database: scripts only.** DDL or DML goes as a file in `docs/scripts/pendientes/quick-<slug>/`, the one place quick writes into `docs/`; `/w:export-scripts` consolidates it later. A fixture or ephemeral database check from the checkout is local proof.
8. **Validate, then commit once.** It compiles, it runs, then your own pass over the diff: delete what is speculative, reuse what exists, keep only tests that prove behavior. A targeted review runs only if the person accepts it: at most 2 agents, one named case each. Show the exact paths and message; on approval, `aw flow commit --source <alias> [--checkout <path>] --message <m> --path <p>…`. A rejected commit leaves the tree as it is, named in the report.
9. **Escalate live to SPEC; PLAN stays deferred.** On `Cambiar a SPEC`, or when the task grows and the person accepts moving up, edited code stays in the tree and is reported. Consent equals invoking the destination command. Then:
   1. materialize the draft by the [`spec-new`](../../commands/spec-new.md) procedure: `aw next-number docs/specs --publish spec-<slug>.md` with the draft on stdin, single pass, **NO RESEARCH**, so its reconnaissance does **not** re-fire. `## Origin` = "escalated from `/w:quick`" + the prompt. The draft is born `status: draft`, only if no spec exists for this objective;
   2. load [`spec-refine-loop`](../spec-refine-loop/LOOP.md) over it.

   PLAN stays deferred: report a seed and `/w:plan-new`. A plan can absorb the working tree later; SPEC restarts the design and treats the code as reference.
10. **Report and stop.** What changed, the check's real output and the commit hash, or the uncommitted state. If the task made a spec or plan line outdated, propose `aw doc amend apply … --check`. A closing question is optional: ask only when something is left for the person (`Cerrar tarea` · `Preguntar algo más`).
