# exports — `export-scripts` (Layer 1)

> This is the **bundle README** for the one export that survives: `export-scripts`. Diagrams, manuals and reports are written by the flows straight into `docs/diagrams`, `docs/manuals` and `docs/reports`, each numbered `NNN-<tipo>-<slug>`; SQL drafts go in `docs/scripts/pendientes/<trabajo>/`. `export-scripts` consolidates them into a bundle and deletes what it consumed. *(Host→`docs/` ingestion is a different plane: [`/w:persist`](../commands/persist.md).)*
>
> **Namespace:** the export body is an **operating manual** (`EXPORT.md` — deliberately not a `SKILL.md`, so no host indexes it as a standalone skill). The user-invocable surface is `/w:export-scripts`, which reads-and-follows [`export-scripts/EXPORT.md`](export-scripts/EXPORT.md).

---

## Principle (boundary) — hard rule

The flows write their document and their deliverables directly in `docs/`; `export-scripts` is invoked by the **user**, as a separate step, to turn the drafts of `docs/scripts/pendientes/` and the bundles already published into the next numbered bundle.

```
docs/scripts/pendientes/<trabajo>/*.sql + published bundles ── export-scripts ──► docs/scripts/NNN-<slug>/
```

## Common properties

1. **Layer 1, explicit** — the **user** invokes it (`/w:export-scripts`). **Never** automatic.
2. **Single-pass** — it reads `docs/scripts/`, synthesizes, writes only its own bundle folder and deletes what it consumed, recorded in `bundle.json`.
3. **DB scripts-only** — it ships migration scripts as a bundle; it **never executes** DDL/DML (a human/DBA applies them).
4. **Git-safe** — publication itself does not commit; the commit is proposed and approved by digest (`aw flow propose-commit --source hub`).

## Runtime CLI (`agent-workflow`, alias `aw`)

- `aw export-scripts prepare [--from hub|bundles] [--exclude <nombre>] [--environment <ambiente>]` — composes the origin and declares it: where it started, what stayed in, what stayed out and why. `hub` (default) is the loose SQL plus the published bundles; `bundles` is only those.
- `aw release-pass link --artifact <ruta> | applied --environment <ambiente>` — the book `--environment` reads: `link` attaches a bundle to a pass by path, `applied` records that its SQL RAN there. Nothing inspects a database.
- `aw next-number docs/scripts` — deterministic numbering, by the folder itself.
- `aw export-scripts check <bundle>` — revalidates a bundle corrected in place, not yet applied.

## Index

| Export | File | Category | Composes |
|---|---|---|---|
| `export-scripts` | [`export-scripts/EXPORT.md`](export-scripts/EXPORT.md) | `docs/scripts` | optional host help |
