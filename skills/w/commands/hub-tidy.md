---
description: Use to put the hub's loose documents in order — numbered into their category, links updated, with approval. Backed by `aw hub-tidy`.
allowed-tools: ["Bash", "Read"]
---

# hub-tidy

No flow. Use the user's language; read `aw hub-tidy --help`.
`aw context-plan --command hub-tidy --root "${CLAUDE_PLUGIN_ROOT}/skills/w"` resolves this guide.

1. Run `aw hub-tidy prepare --json`. Empty `inventory.items` → say there is nothing to order and stop.
2. Read each item only as far as needed to choose its category (`inventory.categories`) and a slug. SQL items already carry `sql_destination`: never name them. Leave out what the person wants untouched.
3. Pipe `{"version":1,"operation":"hub-tidy","input_digest":"<request.input_digest>","state":"proposed","decisions":{"docs":[{"path":"…","category":"docs/reports","slug":"…"}]}}` to `aw hub-tidy validate --json`.
4. Show every move with its number, the links it updates and the `links_stale` it leaves pointing at the old path; ask approval of `approval_digest`: **Aprobar y aplicar** (recommended), **Pedir ajustes**, **Cancelar**.
5. After approval, run `aw hub-tidy apply --approval <digest> --json` with the identical answer, then offer its `next_commit` through `aw flow propose-commit`; commit only with the person's approval.
