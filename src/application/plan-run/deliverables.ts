import {
  DOCS_FOLDER,
  FIXED_FORMS,
  HUB_OWN_FILES,
  SCRIPTS_FOLDER,
  classifyHubPath,
  within,
} from "../../domain/docs-order.js";

/**
 * What a commit of the hub is expected to carry: anything inside `docs/`, in
 * whatever folder and with or without a number. Anything else is reported so
 * the commit can warn about it; the commit still carries it.
 *
 * A removal is expected when it takes away what the order displaces — a draft,
 * a legacy SQL, a bundle, an unsorted document — never a spec or a plan.
 * The hub's records (`records`) ride along with the act that appended to them.
 */

/** What a commit does to a path, as git sees it against HEAD. */
export type PathChange = "new" | "edited" | "removed";

export interface DeliverableViolation {
  path: string;
  /** `outside`: a path written out of `docs/`; `removal`: a removal the order does not expect. */
  kind: "outside" | "removal";
  reason: string;
}

/** Hub-root files a commit may edit, so a moved document's links follow it. */
const EDITABLE_HUB_FILES: ReadonlySet<string> = new Set(["README.md", "AGENTS.md"]);

/** Every hub path a commit carries that is not in `docs/`, nor a removal the order expects. */
export function deliverableViolations(
  changes: readonly { path: string; change: PathChange }[],
  records: ReadonlySet<string> = new Set(),
): DeliverableViolation[] {
  const out: DeliverableViolation[] = [];
  for (const { path, change } of changes) {
    // The hub's own records (the publications ledger) travel with the act that
    // appended to them; they are added to, never taken away.
    if (records.has(path) && change !== "removed") continue;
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
  if (within(path, SCRIPTS_FOLDER)) return null;
  return order.kind === "unsorted"
    ? null
    : "solo se retira un borrador, un bundle o un documento sin ordenar";
}
