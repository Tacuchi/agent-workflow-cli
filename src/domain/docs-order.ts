/**
 * Whether a document of a hub is in order, read from its path alone.
 *
 * One reading shared by the commit boundary, the unsorted-documents notice and
 * `aw hub tidy`, so the three never disagree on what "in order" means. `docs/`
 * has no canon of categories: any folder of it is valid, and what the order
 * asks is a number, `NNN-…`, on the document or on the folder that holds it.
 * Specs and plans keep their `NNN-spec-<slug>.md` / `NNN-plan-<slug>.md` form
 * because the flows read them by it; `docs/scripts/` holds bundles and the
 * drafts of `pendientes/<trabajo>/`. Loose Markdown at the hub root and the
 * folders next to `docs/` belong inside it.
 */

/** Hub-root files that belong to the hub itself; never a document to order. */
export const HUB_OWN_FILES: ReadonlySet<string> = new Set([
  "AGENTS.md",
  "README.md",
  "CLAUDE.md",
  "GEMINI.md",
]);

export const DOCS_FOLDER = "docs";
export const SCRIPTS_FOLDER = "docs/scripts";
export const PENDING_FOLDER = `${SCRIPTS_FOLDER}/pendientes`;

/** Folders of `docs/` with a contract of their own; their content is never reported. */
export const EXEMPT_FOLDERS: readonly string[] = ["docs/decisions", "docs/tools", "docs/context"];

/** A folder's index files, allowed without a number. */
const INDEX_FILES: ReadonlySet<string> = new Set(["README.md", "INDEX.md"]);

/** Folders whose Markdown keeps a fixed form, with the word between number and slug. */
export const FIXED_FORMS: ReadonlyMap<string, string> = new Map([
  ["docs/specs", "spec"],
  ["docs/plans", "plan"],
]);

const SLUG = "[a-z0-9][a-z0-9-]*";
const NUMBERED = /^\d{3,}-/;
/** A bundle folder of `docs/scripts/`: modern, legacy per-session or named. */
const BUNDLE_DIR = /^\d{3,}-[a-z0-9]/;
const WORK = new RegExp(`^${SLUG}$`);

export const NUMBER_IN_FOLDER = "un número NNN- en su misma carpeta";

export type DocPathOrder =
  | { kind: "ordered" }
  /** Belongs to the hub or to a folder with its own contract. */
  | { kind: "exempt" }
  /** A document out of order; `expected` names where or how it should live. */
  | { kind: "unsorted"; expected: string }
  /** Not a document of the hub at all (runtime, code, a non-Markdown root file). */
  | { kind: "outside" };

/** Whether an entry name carries a leading `NNN-`. */
export function isNumbered(name: string): boolean {
  return NUMBERED.test(name);
}

/** How a hub-relative path stands against the order of `docs/`. */
export function classifyHubPath(path: string): DocPathOrder {
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const [head = "", ...rest] = clean.split("/");
  if (rest.length === 0) {
    if (HUB_OWN_FILES.has(clean)) return { kind: "exempt" };
    return clean.toLowerCase().endsWith(".md") ? unsorted(`${DOCS_FOLDER}/`) : { kind: "outside" };
  }
  if (head !== DOCS_FOLDER) {
    return head.startsWith(".") ? { kind: "outside" } : unsorted(`${DOCS_FOLDER}/${head}/`);
  }
  return classifyInDocs(clean, rest);
}

/** A path inside `docs/`; `rest` are its segments after `docs`. */
function classifyInDocs(clean: string, rest: readonly string[]): DocPathOrder {
  const name = rest[rest.length - 1] ?? "";
  if (EXEMPT_FOLDERS.some((folder) => within(clean, folder)) || INDEX_FILES.has(name)) {
    return { kind: "exempt" };
  }
  if (within(clean, SCRIPTS_FOLDER)) return classifyScript(rest.slice(1));
  const folder = `${DOCS_FOLDER}/${rest[0]}`;
  const form = FIXED_FORMS.get(folder);
  if (form !== undefined && rest.length === 2 && name.endsWith(".md")) {
    return fixedFormOf(form).test(name)
      ? { kind: "ordered" }
      : unsorted(`${folder}/NNN-${form}-<slug>.md`);
  }
  return rest.some(isNumbered) ? { kind: "ordered" } : unsorted(NUMBER_IN_FOLDER);
}

/** The name a spec or a plan must have: `NNN-<form>-<slug>.md`. */
function fixedFormOf(form: string): RegExp {
  return new RegExp(`^\\d{3,}-${form}-${SLUG}\\.md$`);
}

function classifyScript(rest: readonly string[]): DocPathOrder {
  const [head = "", work, ...tail] = rest;
  if (BUNDLE_DIR.test(head) && rest.length > 1) return { kind: "ordered" };
  if (`${SCRIPTS_FOLDER}/${head}` === PENDING_FOLDER && work !== undefined && WORK.test(work)) {
    if ((tail[tail.length - 1] ?? "").endsWith(".sql")) return { kind: "ordered" };
  }
  return unsorted(`${PENDING_FOLDER}/<trabajo>/<archivo>.sql`);
}

function unsorted(expected: string): DocPathOrder {
  return { kind: "unsorted", expected };
}

export function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}
