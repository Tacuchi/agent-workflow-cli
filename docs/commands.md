# Commands

`aw --help` lists 23 commands in five groups. `aw <command> --help` gives each one's subcommands, flags, output shape and exit codes; `aw --help --all` also lists the dev-only commands (`harness`, `profiles`, `logs`).

## One step

A writing act runs in one call, once the person approved it in the conversation. No digest travels between calls, and nothing is kept between them: each call derives its position from the document, its boxes and git.

- `flow commit --source <alias> --message <m> --path <p>…` commits exactly those paths of one source. Every path must exist and carry changes; nothing else is staged.
- `flow save` writes the flow's document from stdin.
- `export-scripts apply` publishes the bundle from stdin.
- `hub tidy --apply` applies the suggestions `hub tidy` showed.
- `flow close-batch` and `flow finish` read the plan as it stands, boxes marked by hand included.

`--dry-run` shows what an act would write, without writing. An approval digest from the former two-step form is ignored with a warning. `hub compact`, `doc discard`, `doc settle` and the repairs of `doctor` keep their approval by digest.

**Warnings.** What a command notices and goes on with (plan grammar, a state the flow does not expect, a hub-commit path outside `docs/`, an unknown or ignored flag, long batch evidence, an undeclared validation, a hub with session-model leftovers) comes back in `warnings[] {code, message, action?}` in JSON, or under `Avisos:` in human output. The act completes and the exit code does not change.

**Refusals.** Only policy refuses, naming its cause and an action: PROD without the person's confirmation, running SQL (no command does), a commit path that does not exist or has no changes, a missing checkout or one that is not of the source, and a validation declared failed. Usage errors (a missing argument, unreadable input) are still errors.

**Lock.** An act that needs the hub lock waits up to 10 s for it before answering `LOCK_BUSY`.

## Hub / Sources / Documents

- `source <list|add|remove|set>` — the hub's sources: list them with their Git state and expected branches, declare or update one, remove one (its multi-root visibility and its hub-block entry), and `set working-branch|qa-branch|exception-branch|edit-mode|pipeline`. `set edit-mode in-place|unit` declares checkout editing or isolation units; plans can require `> Aislamiento: unidad`.
- `doc <discard|amend|reseal|settle|branch>` — maintain a spec or plan in place. `discard` marks it abandoned and keeps its number and references. `amend apply` corrects the wording of a closed document in one act, refusing whatever moves scope, criteria or rules; no ledger records it, so `git log -p -- <doc>` lists the corrections and `git revert` undoes one. `reseal` re-seals a plan's baseline line after a review. `settle` settles the live obligations a decision note left on a closed plan. `branch` shows or records a document's own working branch per source, inherited by its plans.
- `doctor` — read-only diagnosis of the installation on every detected host, with the verdict in the exit code; `prepare`/`apply` repair what agent-workflow owns over an approved batch. Subcommands `plugin`, `host` and `visibility` check one plugin package, the external dependencies of installed plugins, or each host's multi-root paths against the declared sources.
- `context <budget|plan>` — `budget` measures what the `w` bundle costs to load against a frozen baseline; `plan` returns a command's ordered read-set.
- `multiroot <attach|detach>` — register or remove multi-root paths in the hosts' settings.
- `hub <init|move|tidy|compact|block|migrate>`:
  - `init` materializes the runtime early; with `--source`, configures the hub's sources.
  - `move` moves a hub and repairs its references.
  - `tidy` shows, without writing, each loose document numbered in its own folder and each folder of documents at the hub root moved to `docs/<name>/`; `--apply` applies them under the lock, all or nothing, with the links updated; `--only <path>` limits it. Nothing changes category.
  - `compact` reviews hub knowledge and recoverable archives.
  - `block` reads or writes the hub block in `AGENTS.md`.
  - `migrate` brings the block and open plans to the current model; `--documents` deletes what the session model left (`sessions/`, `HISTORY.md`, `claims.jsonl`), rewrites the plans whose state it can deduce and commits those paths, in one call.

## Hubs / Branches

- `hubs [scan|prune|status|sync]` — the machine's hub registry: list hubs, find and register them, drop stale ones, one line of pending work per hub, and project them to the IDE (`.code-workspace`) and to Herdr workspaces.
- `git-flow <sync|to-dev|to-qa|to-prod> [--source|--all] [--target] [--dry-run]` — per-source branch flows (sync working ← base, promote to dev/QA/PROD) with conflict pause; `--all` processes every source. PROD publishes only with the person's confirmation. Also available from the TUI.
- `merge-state` — the in-progress merge of each repository: origin, destination and conflicted files.
- `check-branch` — a source is on its expected working branch, or a file falls in the flow's isolation unit.

## Reading

- `status` — what is pending in the hub, derived from `docs/`, git and the pass ledger: specs and plans with their state and next step, and how many documents `hub tidy` would order.
- `resume` — what to resume next and the exact command that re-enters it.
- `host-memory` — what the other hosts on this machine learned about agent-workflow in their curated memory.
- `stack` — the project's language, framework, database and build tool.
- `skills` — the skill each role is bound to after the `skills.toml` cascade.

## Orchestration

- `flow <read|save|commit|close-batch|finish|unit>` — SPEC, PLAN and QUICK without stored state: read where a document stands, save it, commit exact paths, close a batch or the plan, and create the isolation unit of a batch or a QUICK.
- `next-number <folder> [--publish <name>] [--dry-run]` — the next `NNN` of any folder of the hub, nested or not, counted from its own entries; for `docs/scripts` the bundles linked in the pass ledger count too. `--publish` writes stdin as `<NNN>-<name>` by exclusive creation. The query and `--publish` answer the same number for the same folder.
- `cut-intent <declare|show>` — the intended order and grouping of the plans cut from one spec. Declaring again corrects it and keeps the previous record legible; executing out of order is only warned.
- `release-pass <list|declare|arrived|applied|revert|link>` — the pass to production as its own object, because closed is not released. `arrived` registers one source's arrival; `applied` registers that the pass ran against a named environment; `revert` adds a reversion without erasing arrivals; `link` attaches a hub document. Registering declares a fact somebody already knows; it feeds the `production` axis of `status`/`resume` and the `--environment` filter of `export-scripts`.
- `plan lint` — every plan grammar violation at once.

## Exports / Tools

- `export-scripts <prepare|apply|check>` — consolidate SQL into `docs/scripts/NNN-<slug>/`: category folders numbered from `01` in the order of application, mirrored under `rollback/`, with `rollback/00-ROLLBACK.sql`. `prepare` builds the request and writes nothing; `apply` publishes the answer, deletes what the bundle consumed from `docs/scripts/pendientes/` and records it in `bundle.json` with its digest. `check <bundle>` revalidates a published bundle, current or earlier layout, and rewrites its `bundle.json` while no pass records it as applied; once applied, it names the environment and suggests a new bundle. It NEVER executes SQL.
- `code-scan` — scan files for release patterns such as localhost URLs, secrets and TODOs.
- `self <install|install-skill|install-hooks|uninstall|update|doctor|detect-hosts|namespace|…>` — the CLI itself: installation per host, hooks, updates and namespace.
