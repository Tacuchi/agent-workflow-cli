---
description: Use to consolidate the hub's pending SQL into a docs/scripts/ bundle from a declared origin — continuous forwards plus rollback. `aw export-scripts` checks shape and NEVER executes DML/DDL. Never automatic.
argument-hint: "[--from hub|bundles] [--exclude <nombre>] [--environment <ambiente>] [--source <alias>]"
allowed-tools: ["Bash", "Read"]
---

## Run

1. `aw export-scripts prepare --format human` (+ flags) → origin, material, destination, `input_digest`.
2. Answer with one JSON — `aw export-scripts --help` publishes the envelope. `slug` goes at the root; copy `scope` **verbatim**, including `scope.seal`; 3 and 4 never repeat flags. The approved `NNN` is immutable.
3. Write it with the file tool; `aw export-scripts validate --format human < <file>` → preview + digest; confirm scope.
4. `aw export-scripts apply --approval <digest> < <file>`. Rejected? Fix, revalidate.

## What it produces

- `docs/scripts/NNN-<slug>/`: README; forwards `NN-<categoría>/NN-<nombre>.sql`, folders from `01` in order of application; mirror `rollback/NN-<categoría>/` + `rollback/00-ROLLBACK.sql`.
- What it consumed leaves `pendientes/`, recorded in `bundle.json`.
- Bundle fixed in place, not yet `applied`: `aw export-scripts check <bundle>`. Applied: new bundle.
- Nothing executes DML/DDL. Never write into `docs/` with a file tool.

## Net final state

Publish the final state, not a chronology: omit transients, write migrations in final form, reconcile the code.
Rollback safely reverses it; exclude concrete identities and test seeds. A previous bundle in the
origin is `MATERIAL A RECONCILIAR`, not history: two that contradict publish their net state, not their sum.
`ESTADO FINAL NETO` · `orden seguro para las dependencias` · `objetos compartidos y necesarios para el estado final`

## More context

`aw context-plan --command export-scripts --signal <s> --root "${CLAUDE_PLUGIN_ROOT}/skills/w"` returns the extra documents a case needs; read exactly those:

- `authoring` — the origin or the rollback is not obvious → [`../exports/export-scripts/EXPORT.md`](../exports/export-scripts/EXPORT.md), no longer loaded on the normal path
