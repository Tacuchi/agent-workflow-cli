import {
  HUB_OWN_FILES,
  NUMBERED_CATEGORIES,
  SCRIPTS_FOLDER,
  classifyHubPath,
} from "../../domain/docs-order.js";

/**
 * Where a commit of the hub may write: its specs and plans, research and the
 * deliverable folders, each new document with its category's number.
 *
 * Only what is NEW has to be in order: a document already versioned keeps being
 * editable whatever its name, and putting it in order is `aw hub-tidy`'s job.
 * A removal passes when it takes away what the order displaces — a draft, a
 * legacy SQL, an archived bundle, an unsorted document — never a spec or a plan.
 */

/** What a commit does to a path, as git sees it against HEAD. */
export type PathChange = "new" | "edited" | "removed";

export interface DeliverableViolation {
  path: string;
  reason: string;
}

/** Folders a hub commit may touch. */
const WRITABLE_FOLDERS: readonly string[] = [
  ...NUMBERED_CATEGORIES.map((category) => category.folder),
  SCRIPTS_FOLDER,
];

/** Hub-root files a commit may edit, so a moved document's links follow it. */
const EDITABLE_HUB_FILES: ReadonlySet<string> = new Set(["README.md", "AGENTS.md"]);

const FIXED = new Set(["docs/specs", "docs/plans"]);

/** Every hub path a commit carries must be a flow document or a well-shaped deliverable. */
export function deliverableViolations(
  changes: readonly { path: string; change: PathChange }[],
): DeliverableViolation[] {
  const out: DeliverableViolation[] = [];
  for (const { path, change } of changes) {
    const reason = violation(path, change);
    if (reason !== null) out.push({ path, reason });
  }
  return out;
}

function violation(path: string, change: PathChange): string | null {
  const folder = WRITABLE_FOLDERS.find((entry) => path.startsWith(`${entry}/`));
  if (change === "removed") return removalViolation(path, folder);
  if (folder === undefined) {
    if (change === "edited" && EDITABLE_HUB_FILES.has(path)) return null;
    return `fuera de ${WRITABLE_FOLDERS.join(", ")}`;
  }
  if (change === "edited") return null;
  const order = classifyHubPath(path);
  if (order.kind === "ordered" || order.kind === "exempt") return null;
  if (order.kind === "unsorted") {
    return folder === SCRIPTS_FOLDER
      ? `un SQL nuevo va en ${order.expected}`
      : `un documento nuevo de ${folder} lleva número: ${order.expected}`;
  }
  return `fuera de ${WRITABLE_FOLDERS.join(", ")}`;
}

function removalViolation(path: string, folder: string | undefined): string | null {
  if (folder !== undefined && FIXED.has(folder)) {
    return "una spec o un plan no se retiran en un commit del hub";
  }
  if (HUB_OWN_FILES.has(path)) return "un archivo propio del hub no se retira";
  if (folder === SCRIPTS_FOLDER) return null;
  return classifyHubPath(path).kind === "unsorted"
    ? null
    : "solo se retira un borrador, un bundle o un documento sin ordenar";
}
