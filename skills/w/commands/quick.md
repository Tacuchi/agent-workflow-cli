---
description: Use for a scoped, direct task that warrants no spec or plan — a fix, a tweak, a chore ("fix this bug", "rename X"). Starts quick-loop with minimal ceremony; in docs/ it writes only SQL drafts. Escalates when the objective exceeds a quick: to SPEC live with consent, to PLAN deferred.
argument-hint: <prompt with the scoped task>
allowed-tools:
  [
    "Bash",
    "Read",
    "Write",
    "Edit",
  ]
---

# quick — trampoline to the lightweight loop

Delegates to `quick-loop`; git is its only record, unless the size gate escalates first.

> **Minimum context — a guide; only Git/DB is fixed. Read even if nothing else is:**
>
> 1. **Read first** — the prompt, what this conversation already settled, and `git status` of each source the task touches.
> 2. **Size gate before any work** — two or more signals (architecture · ≥2 sources · several deliverables · large refactor · ambiguous requirements) → ask `Cambiar a SPEC` *(recommended)* · `Seguir en quick` · `Recortar alcance`. If it escalates, nothing is written.
> 3. **Git/DB** — once the person approves the paths, `aw flow commit --source <alias> --message <m> --path <p>…` (`--checkout <path>` in a unit or worktree). SQL is a file in `docs/scripts/pendientes/quick-<slug>/`, never executed.
> 4. **Language** — everything user-facing goes in the **user's language**.

## Run the loop

Read [`quick-loop`](../loops/quick-loop/LOOP.md) and follow it with `$ARGUMENTS` as the task. The loop is this command's manual, not a skill invocable by name.

## More context

`aw context plan --command quick --signal <s> --root "${CLAUDE_PLUGIN_ROOT}/skills/w"` returns the extra documents a case needs; read exactly what it lists:

- `engine` — the task needs the full loop engine or the code policies (a rubric to ratify, a targeted review, subagents, tooling) → [`../loops/CHASSIS.md`](../loops/CHASSIS.md), [`../loops/CODE-POLICIES.md`](../loops/CODE-POLICIES.md)
- `db` — the task reads or writes a database → [`../modules/DB-SCRIPTS-ONLY.md`](../modules/DB-SCRIPTS-ONLY.md)
- `probe` — a runnable doubt has to be settled by running something → [`../modules/PROBE.md`](../modules/PROBE.md)
- `adopted` — the conversation already established the analysis → [`../modules/ADOPTED-CONTEXT.md`](../modules/ADOPTED-CONTEXT.md)
