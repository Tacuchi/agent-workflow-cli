import {
  DEFAULT_DOCS_LAYOUT,
  type DocsLayout,
  HUB_OWN_FILES,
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
 * The hub's records (`records`) ride along with the act that appended to them.
 */

/** What a commit does to a path, as git sees it against HEAD. */
export type PathChange = "new" | "edited" | "removed";

export interface DeliverableViolation {
  path: string;
  reason: string;
}

const FIXED = new Set(["docs/specs", "docs/plans"]);

/** Hub-root files a commit may edit, so a moved document's links follow it. */
const EDITABLE_HUB_FILES: ReadonlySet<string> = new Set(["README.md", "AGENTS.md"]);

/** Every hub path a commit carries must be a flow document or a well-shaped deliverable. */
export function deliverableViolations(
  changes: readonly { path: string; change: PathChange }[],
  layout: DocsLayout = DEFAULT_DOCS_LAYOUT,
  records: ReadonlySet<string> = new Set(),
): DeliverableViolation[] {
  const folders = writableFolders(layout);
  const out: DeliverableViolation[] = [];
  for (const { path, change } of changes) {
    // The hub's own records (the publications ledger) travel with the act that
    // appended to them; they are added to, never taken away.
    if (records.has(path) && change !== "removed") continue;
    const reason = violation(path, change, layout, folders);
    if (reason !== null) out.push({ path, reason });
  }
  return out;
}

/** Folders a hub commit may touch: the numbered categories, the scripts and the free folders. */
function writableFolders(layout: DocsLayout): string[] {
  return [...layout.categories.map((category) => category.folder), layout.scripts, ...layout.free];
}

function violation(
  path: string,
  change: PathChange,
  layout: DocsLayout,
  folders: readonly string[],
): string | null {
  const folder = folders.find((entry) => path.startsWith(`${entry}/`));
  if (change === "removed") return removalViolation(path, folder, layout);
  if (folder === undefined) {
    if (change === "edited" && EDITABLE_HUB_FILES.has(path)) return null;
    return `fuera de ${folders.join(", ")}`;
  }
  if (change === "edited") return null;
  const order = classifyHubPath(path, layout);
  if (order.kind === "ordered" || order.kind === "exempt") return null;
  if (order.kind === "unsorted") {
    return folder === layout.scripts
      ? `un SQL nuevo va en ${order.expected}`
      : `un documento nuevo de ${folder} lleva número: ${order.expected}`;
  }
  return `fuera de ${folders.join(", ")}`;
}

/**
 * A spec or a plan never leaves in a hub commit; what sits unnumbered in
 * their folders is not one yet, so ordering it away is a removal like any other.
 */
function removalViolation(
  path: string,
  folder: string | undefined,
  layout: DocsLayout,
): string | null {
  const order = classifyHubPath(path, layout);
  if (folder !== undefined && FIXED.has(folder) && order.kind !== "unsorted") {
    return "una spec o un plan no se retiran en un commit del hub";
  }
  if (HUB_OWN_FILES.has(path)) return "un archivo propio del hub no se retira";
  if (folder === layout.scripts) return null;
  return order.kind === "unsorted"
    ? null
    : "solo se retira un borrador, un bundle o un documento sin ordenar";
}
