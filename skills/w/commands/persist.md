---
description: Use when work already produced in this conversation (analysis, conclusions, a plan) should be saved into docs/ — classifies its shape and routes it to research, spec draft or plan adoption, saved with `aw next-number --publish`. Transversal: no flow, no loop.
argument-hint: [what to persist — empty = the conversation's latest finished deliverable]
allowed-tools:
  [
    "Bash",
    "Read",
    "Edit",
  ]
---

# persist — persist in-conversation work into `docs/`

Captures **work already produced in this conversation** — host-native or not (a `/goal` run, plan mode, plain chat analysis) — and saves it into `docs/`, classified by shape.

> **Hard floor — applies even if you read nothing beyond this file:**
>
> 1. **Adopt, don't re-derive** — single pass, **NO RESEARCH**: transcribe/organize what the conversation already established. New investigation is flow work (`spec-refine`, `quick`), never this command's.
> 2. **Write boundary** — you classify and write; a new document is born only through `aw next-number <folder> --publish <name>.md` (content on stdin), which numbers and writes in one act. An approved update is an `Edit` of that file.
> 3. **Never invent the number** — `<name>` carries no `NNN`; the CLI prefixes it and stamps the H1.
> 4. **Confirm before writing** — classification, folder and name go through **structured-choice** (canonical [option shape](../loops/CHASSIS.md#structured-choice-design--batching) + [per-host binding](../harness/HARNESS.md#harness-binding-matrix)).
> 5. **Language** — headings in English (parse contract); content in the **user's language**.

## Input

`$ARGUMENTS` names what to persist (or is empty → the conversation's most recent finished deliverable). The **source is the conversation itself**. If nothing persistable exists yet, say so and stop — do not manufacture content.

## Run

1. **Classify** the shape and pick the folder; any folder of `docs/` is valid.
2. **Look for a duplicate** — `aw next-number <folder> --dry-run` lists the folder; read the likely match. Same work already there → ask: update it or write a sibling perspective.
3. **Confirm** classification, folder and name with the user via structured-choice.
4. `aw next-number <folder> --publish <name>.md` with the finished document on stdin → `published_path`. The same name and content reuse the file; changed content gets a new number.

No prior `/w:hub-init` is needed: the first write materializes the hub runtime.

## More context

`aw context-plan --command persist --signal classification --root "${CLAUDE_PLUGIN_ROOT}/skills/w"` returns the routing table: [`../modules/PERSIST-ROUTING.md`](../modules/PERSIST-ROUTING.md). Read exactly what it lists.
