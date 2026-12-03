---
description: Use when a plan is ready to implement. Runs plan-exec-loop over docs/plans/PPP-plan-<slug>.md, re-inferring continuous batches and deferring their validation, review and single-per-source commits to batch close.
argument-hint: <docs/plans/PPP-plan-<slug>.md>
allowed-tools:
  [
    "Bash",
    "Read",
    "Write",
    "Edit",
  ]
---

# plan-exec — trampoline to the execution loop

Starts or resumes `plan-exec-loop`. Phases are verifiable states; batches are execution units, re-inferred from live state by [`PLAN-EXECUTION-BATCHES`](../modules/PLAN-EXECUTION-BATCHES.md).

> **Minimum context — a guide; only Git/DB is fixed. Read even if nothing else is:**
>
> 1. **Read first** — `aw flow read --flow plan-exec --doc <plan>` returns its state and next step. The plan, its boxes and git are the record.
> 2. **Git/DB** — per batch take its unit (`aw flow unit --plan <PPP> --batch <Bn> --source <alias>`); once the person approves the exact paths, `aw flow commit --checkout <unit path>`. SQL is a file in `docs/scripts/pendientes/plan-PPP/`, never executed.
> 3. **Ask, don't invent** — what only the person decides goes through a question with the recommended option first.
> 4. **Language** — everything user-facing goes in the **user's language**.

## Run the loop

Read [`plan-exec-loop`](../loops/plan-exec-loop/LOOP.md) and follow it: entry gate, batches, then validate, commit and `aw flow close-batch` each; `aw flow finish` at the end. A structural gap or deviation goes back to `/w:plan-refine`, a changed promise to `/w:spec-refine`. Resumable from `> Próximo paso:` and the boxes.

## More context

`aw context plan --command plan-exec --signal <s> --root "${CLAUDE_PLUGIN_ROOT}/skills/w"` returns the extra documents a case needs; read exactly what it lists:

- `db` — the plan touches a database → [`../modules/EXEC-DB-POLICY.md`](../modules/EXEC-DB-POLICY.md)
- `probe` — a task is a PoC → [`../modules/EXEC-PROBE-TASKS.md`](../modules/EXEC-PROBE-TASKS.md)
- `note` — a divergence may be registered as a decision note → [`../modules/DECISION-NOTES.md`](../modules/DECISION-NOTES.md)
- `simulation` — only when the change carries temporary behavior → [`../modules/SIMULATION-LIFECYCLE.md`](../modules/SIMULATION-LIFECYCLE.md)
