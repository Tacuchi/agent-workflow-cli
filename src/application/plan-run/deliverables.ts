import {
  DOCS_FOLDER,
  FIXED_FORMS,
  HUB_OWN_FILES,
  SCRIPTS_FOLDER,
  classifyHubPath,
  within,
} from "../../domain/docs-order.js";

/**
 * Where a commit of the hub may write: anything inside `docs/`, in whatever
 * folder and with or without a number — putting a document in order is
 * `aw hub-tidy`'s suggestion, never a refusal here.
 *
 * A removal passes when it takes away what the order displaces — a draft, a
 * legacy SQL, a bundle, an unsorted document — never a spec or a plan.
 * The hub's records (`records`) ride along with the act that appended to them.
 */

/** What a commit does to a path, as git sees it against HEAD. */
export type PathChange = "new" | "edited" | "removed";

export interface DeliverableViolation {
  path: string;
  reason: string;
}

/** Hub-root files a commit may edit, so a moved document's links follow it. */
const EDITABLE_HUB_FILES: ReadonlySet<string> = new Set(["README.md", "AGENTS.md"]);

/** Every hub path a commit carries must live in `docs/`, or be a removal the order allows. */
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
    if (reason !== null) out.push({ path, reason });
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
