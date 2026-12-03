---
description: Use to put the hub's loose documents in order — numbered in their own folder, root folders moved into docs/, links updated, with approval. Backed by `aw hub tidy`.
allowed-tools: ["Bash", "Read"]
---

# hub-tidy

No flow. Use the user's language; read `aw hub tidy --help`.
`aw context plan --command hub-tidy --root "${CLAUDE_PLUGIN_ROOT}/skills/w"` resolves this guide.

1. `aw hub tidy --format human` shows what the CLI suggests; nothing to suggest → say so and stop.
2. Show every move and the `links_stale` it leaves; ask: **Aprobar y aplicar** (recommended), **Pedir ajustes**, **Cancelar**. An adjustment narrows with `--only <ruta>`.
3. After approval, `aw hub tidy --apply [--only <ruta>]` applies all or nothing; offer its `next_commit`; once the person approves, `aw flow commit --source hub` with those paths.
