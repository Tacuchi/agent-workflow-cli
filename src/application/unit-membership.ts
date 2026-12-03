import { hubKey, parseUnitPath } from "../domain/isolation-unit.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { HubFuente } from "./parsers/hub-block.js";
import type { PathsService } from "./paths-service.js";

/** Source of a file in its declared checkout or in one of this hub's flow units. */
export function findOwningSource(
  sources: readonly HubFuente[],
  filePath: string,
  unitsRoot?: string,
): HubFuente | null {
  for (const source of sources) {
    if (source.path === null) continue;
    const root = source.path.endsWith("/") ? source.path : `${source.path}/`;
    if (filePath === source.path || filePath.startsWith(root)) return source;
  }
  if (unitsRoot === undefined) return null;
  const identity = parseUnitPath(unitsRoot, filePath);
  if (identity === null) return null;
  return sources.find((source) => source.alias === identity.alias) ?? null;
}

/** Every unit under this hub's key or one of its previous keys. */
export async function hubUnitPaths(
  fs: FileSystemPort,
  paths: PathsService,
  root: string,
): Promise<(path: string) => boolean> {
  const keys = new Set([hubKey(paths.hubDir())]);
  await addPreviousHubKeys(fs, paths, keys);
  return (path) => {
    const unit = parseUnitPath(root, path);
    return unit !== null && keys.has(unit.hubKey);
  };
}

async function addPreviousHubKeys(
  fs: FileSystemPort,
  paths: PathsService,
  keys: Set<string>,
): Promise<void> {
  try {
    const local: unknown = JSON.parse(await fs.readText(paths.cwdLocalConfigFile()));
    if (
      local &&
      typeof local === "object" &&
      "previous_keys" in local &&
      Array.isArray(local.previous_keys)
    ) {
      for (const key of local.previous_keys) if (typeof key === "string") keys.add(key);
    }
  } catch {
    /* legacy hub */
  }
}
