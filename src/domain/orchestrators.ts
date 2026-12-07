import type { Harness } from "./harnesses.js";

/**
 * The terminal orchestrators an agent can be running inside, by the one
 * environment variable each exports to its panes.
 *
 * Source: the `master` skill (agent-skills, `skills/orchestration/master`),
 * which detects the same four. An orchestrator it does not name here only
 * loses the fresh-pane suggestion; detection changes no other behavior.
 */
export const ORCHESTRATORS = [
  { id: "herdr-core", envMarker: "HC_TERMINAL_ID" },
  { id: "orca", envMarker: "ORCA_TERMINAL_HANDLE" },
  { id: "paradev", envMarker: "SUPERSET_TERMINAL_ID" },
  { id: "agentsroom", envMarker: "AGENTSROOM_AGENT_ID" },
] as const;

export type OrchestratorId = (typeof ORCHESTRATORS)[number]["id"];

export interface Orchestrator {
  id: OrchestratorId;
  /** `env:<VARIABLE>` — how it was detected. */
  detected_via: string;
  /** How `master` is invoked on the agent host: `$master` in Codex, `/master` elsewhere. */
  invocation: "$master" | "/master";
}

/** The orchestrator this process runs inside, or null when no marker is set. */
export function detectOrchestrator(
  envGet: (k: string) => string | undefined,
  agentHost: Harness,
): Orchestrator | null {
  for (const spec of ORCHESTRATORS) {
    if (envGet(spec.envMarker)) {
      return {
        id: spec.id,
        detected_via: `env:${spec.envMarker}`,
        invocation: agentHost === "codex" ? "$master" : "/master",
      };
    }
  }
  return null;
}
