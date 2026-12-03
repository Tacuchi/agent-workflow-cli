# CODE-POLICIES — policies for code-editing loops

For **`plan-exec-loop`** (per batch) and **`quick-loop`** (under its `engine` signal): Git units, DB scripts-only and validation order.

## Git within a flow

Sources are edited on a verified branch (`aw check-branch`); switching needs consent. The person approves a commit's paths and message in the conversation; one `aw flow commit` makes it. A rejected commit leaves the changes in the tree, named in the report.

Each batch takes a unit per source, `aw flow unit --plan <PPP> --batch <Bn> --source <alias>` (a QUICK: `--quick <slug>`; another base: `--from <ref>`), and commits there with `--checkout <path>`. An in-place hub (`Modo de edición: in-place`) commits only its own paths in the declared checkout; a plan may override it with `> Aislamiento: unidad`.

Integrating a unit is ordinary git: with consent, merge its branch into the source's working branch; a conflict stays open for the person (`aw merge-state`). Frontend dependencies install inside each unit.

**DB scripts-only.** The `db` module holds the rule: [`../modules/DB-SCRIPTS-ONLY.md`](../modules/DB-SCRIPTS-ONLY.md).

## Validation order — compile, run, then targeted review

Before any commit the unit (a plan-exec batch, the quick task) is judged by what runs, cheapest first.

1. **Compile first** — after each change.
2. **Run at the end** — it builds, starts (one smoke call) and passes the declared validations. Only command output counts.
3. **Targeted review — optional, asked first** — once green, the host names the cases and asks the person; accepted → at most **2** agents, one case each, or inline without subagents.

The author's own pass over its diff:

- **Installed conventions** for the stack, found by `description`; with none: clear names, no silenced errors, no secrets, parametrized SQL, no dead code.
- **Minimality lens** (holds with no external skill): flag `delete` (dead or speculative code), `stdlib` (reinvented standard library), `native` (a dependency doing what the platform does), `yagni` (one-implementation abstraction, config nobody sets), `shrink` (same behavior, fewer lines).
- **Test-value lens**: every added test proves behavior, a rule, a contract or a regression. Flag `overtest` for tests that mirror structure; `overtest` prunes redundancy, never a check that guards behavior or security.
- **Temporary simulation check** (only when the change carries one): stubs are named as such, sit at the declared boundary, and no configuration can select them in a production runtime.
- **Tooling check**: reusable tooling lives under `docs/tools/<slug>/` with a README and a row in `docs/tools/README.md`. Review their usability and evidence before closing; host help is optional and its absence never defers the tool.
- **Findings**: fix and re-run, or defer them justified to `Open questions`; never weaken a check ([`CHASSIS.md`](CHASSIS.md) § *Verification-first*).
