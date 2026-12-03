# PERSIST-ROUTING — which shape goes where

Loaded when classifying what to persist (signal `classification`).

| Shape | Signals | Folder · `--publish` name |
|---|---|---|
| **Analysis / conclusions / design notes** | findings, comparisons, diagnoses, adjudications, recommendations | `docs/research` · `research-<slug>.md` |
| **Requirement** | describes a *wish*: what should exist/change, acceptance criteria derivable | `docs/specs` · `spec-<slug>.md`, born `status: draft`, `## Origin` = "adopted from host conversation" → offer `/w:spec-refine` |
| **Plan** | already answers the *how*: phases/tasks/solution — e.g. the host plan-mode output | `docs/plans` · `plan-<slug>.md` (adoption) → offer `/w:plan-refine` / `/w:plan-exec` |
| **Durable UI idea** | screens, flows, states meant to last | spec **first**; record the functional choice and reason in `## Decisions`, with observable effects in criteria/scenarios; `persist` writes no UI package |
| Other material | inputs, notes, references | the `docs/` folder the user names · `<slug>.md` |
| Mixed / ambiguous | e.g. analysis that ends in a requirement | one publish per document, each confirmed; a research doc plus a spec draft that cites it is a valid split |

## `docs/research/` — the analysis home

Standalone analyses: neither spec nor plan, but worth keeping. Belongs to **no flow**; loops never read it implicitly (a flow cites it in a spec's `## Origin` or a quick prompt). Git-shareable: the exchange surface for **N agents analyzing the same situation**.

> **Anti-duplicate is a decision, not an accident.** Same work already there → the user chooses between updating that document and writing a sibling perspective. A second near-identical document is never created silently.
