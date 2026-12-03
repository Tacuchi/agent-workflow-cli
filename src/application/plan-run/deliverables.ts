import {
  DOCS_FOLDER,
  FIXED_FORMS,
  HUB_OWN_FILES,
  classifyHubPath,
  within,
} from "../../domain/docs-order.js";

/**
 * What a commit of the hub is expected to carry: anything inside `docs/`, in
 * whatever folder and with or without a number. Anything else is reported so
 * the commit can warn about it; the commit still carries it.
 *
 * Any document of `docs/` may be removed or moved away, since the folder is
 * free; only a spec, a plan or a file of the hub itself is reported.
 */

/** What a commit does to a path, as git sees it against HEAD. */
export type PathChange = "new" | "edited" | "removed";

export interface DeliverableViolation {
  path: string;
  /** `outside`: a path written out of `docs/`; `removal`: a spec, a plan or a hub file removed. */
  kind: "outside" | "removal";
  reason: string;
}

/** Hub-root files a commit may edit, so a moved document's links follow it. */
const EDITABLE_HUB_FILES: ReadonlySet<string> = new Set(["README.md", "AGENTS.md"]);

/** Every hub path a commit carries out of `docs/`, and every removal of a spec, a plan or a hub file. */
export function deliverableViolations(
  changes: readonly { path: string; change: PathChange }[],
): DeliverableViolation[] {
  const out: DeliverableViolation[] = [];
  for (const { path, change } of changes) {
    const reason = violation(path, change);
    if (reason !== null)
      out.push({ path, kind: change === "removed" ? "removal" : "outside", reason });
  }
  return out;
}

function violation(path: string, change: PathChange): string | null {
  if (change === "removed") return removalViolation(path);
  if (within(path, DOCS_FOLDER)) return null;
  if (change === "edited" && EDITABLE_HUB_FILES.has(path)) return null;
  return `fuera de ${DOCS_FOLDER}/`;
}

/**
 * A spec or a plan never leaves in a hub commit; what sits unnumbered in
 * their folders is not one yet, so ordering it away is a removal like any other.
 */
function removalViolation(path: string): string | null {
  const order = classifyHubPath(path);
  const fixed = [...FIXED_FORMS.keys()].some((folder) => within(path, folder));
  if (fixed && order.kind !== "unsorted") {
    return "una spec o un plan no se retiran en un commit del hub";
  }
  if (HUB_OWN_FILES.has(path)) return "un archivo propio del hub no se retira";
  return null;
}
