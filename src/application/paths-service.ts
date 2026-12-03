import { dirname, join } from "node:path";
import { unitsRoot } from "../domain/isolation-unit.js";
import type { EnvPort } from "../ports/env.js";
import type { FileSystemPort } from "../ports/file-system.js";
import { AGENT_WORKFLOW_MARKER_FILE } from "../runtime/agent-workflow-marker.js";
import { resolveHubDirectory } from "../runtime/hub-resolution.js";
import type { Namespace } from "../runtime/namespace.js";
import { localDateIso } from "./dates.js";
import { hubBlockMarkers } from "./parsers/hub-block.js";

export interface HubBlockMarkers {
  start: string;
  end: string;
}

export class PathsService {
  constructor(
    private readonly ns: Namespace,
    private readonly home: string,
    /** Resolved agent-workflow root, not necessarily the process cwd. */
    private readonly root: string,
  ) {}

  get namespace(): Namespace {
    return this.ns;
  }

  /** The resolved agent-workflow hub root. */
  hubDir(): string {
    return this.root;
  }

  // user-level (~/.${ns}/...)
  userRoot(): string {
    return join(this.home, `.${this.ns}`);
  }
  userLogsDir(): string {
    return join(this.userRoot(), "logs");
  }
  /**
   * Global, user-level daily operational log for the given local calendar day:
   * `~/.${ns}/logs/agent-workflow-YYYY-MM-DD.log`. The `agent-workflow-` prefix is
   * literal, independent of the namespaced dir; the date uses
   * LOCAL parts so it matches the user's "today".
   */
  userDailyLogFile(date: Date): string {
    return join(this.userLogsDir(), `agent-workflow-${localDateIso(date)}.log`);
  }
  userLibConfigDir(): string {
    return join(this.userRoot(), "lib", "config");
  }
  userRuntimeJson(): string {
    return join(this.userRoot(), "agent-workflow", "runtime.json");
  }
  userConfigMd(): string {
    return join(this.userRoot(), "user-config.md");
  }
  userPluginVersionFile(flow: string): string {
    return join(this.userRoot(), flow, ".plugin-version");
  }
  userCoreLibMarker(): string {
    return join(this.userRoot(), "lib", `.${this.ns}-core-version`);
  }
  /**
   * Root of every flow's isolation units, across every hub.
   *
   * Deliberately OUTSIDE any repository: a worktree nested inside its own source
   * would show up in that source's status, its ignores and its own scans.
   */
  userUnitsDir(): string {
    return unitsRoot(this.userRoot());
  }

  // hub-level (.${ns}/... at the resolved agent-workflow root)
  cwdRoot(): string {
    return join(this.root, `.${this.ns}`);
  }
  cwdSessionsDir(): string {
    return join(this.cwdRoot(), "sessions");
  }
  cwdLocalConfigFile(): string {
    return join(this.cwdRoot(), "local.json");
  }
  /**
   * The hub's own mark — what the resolver reads to tell an agent-workflow
   * hub from a host tool's directory that happens to hold a `sessions/`.
   */
  cwdMarkerFile(): string {
    return join(this.cwdRoot(), AGENT_WORKFLOW_MARKER_FILE);
  }
  cwdLockFile(): string {
    return join(this.cwdRoot(), ".lock");
  }
  // skills.toml — capability role → skill bindings (cascade: global then hub)
  userSkillsToml(): string {
    return join(this.userRoot(), "skills.toml");
  }
  cwdSkillsToml(): string {
    return join(this.cwdRoot(), "skills.toml");
  }

  // AGENTS.md hub block markers
  blockMarkers(): HubBlockMarkers {
    return hubBlockMarkers(this.ns);
  }
}

/**
 * Resolve the hub root directory.
 *
 * Graduation always lands at the hub root (the parent of `.<ns>/`),
 * regardless of how many sources the hub declares.
 *
 * Walks up from the resolved agent-workflow root looking for the nearest directory
 * that contains the canonical `.<ns>/sessions/` marker. This guarantees that
 * even when the user invoked the CLI from a source subdirectory, graduation
 * keeps using the single bootstrap coordinate rather than re-reading raw cwd.
 *
 * Fallback: if no canonical marker is found anywhere up the tree, returns the
 * given start unchanged. The command bootstrap already made that start the
 * implicit agent-workflow root, so this never guesses a Git root.
 */
export async function resolveHubRoot(
  fs: FileSystemPort,
  _env: EnvPort,
  paths: PathsService,
): Promise<string> {
  return resolveHubRootFrom(fs, paths, paths.hubDir());
}

/**
 * The same walk, for a caller that holds no `EnvPort`.
 *
 * It starts from the paths service's resolved hub root. A caller that
 * holds a source-local `from` can still ask for the nearest canonical marker.
 */
export async function resolveHubRootFrom(
  fs: FileSystemPort,
  paths: PathsService,
  from: string = paths.hubDir(),
): Promise<string> {
  if (from === paths.hubDir()) return from;
  const resolved = await resolveHubDirectory(
    fs,
    {
      root: paths.hubDir(),
      namespace: paths.namespace,
      namespaceSource: "default",
      materialized: true,
    },
    from,
    dirname(paths.userRoot()),
  );
  return resolved.root;
}
