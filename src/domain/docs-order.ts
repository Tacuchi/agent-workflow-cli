/**
 * Where each document of a hub belongs, read from its path alone.
 *
 * One reading shared by the commit boundary, the unsorted-documents notice and
 * `aw hub-tidy`, so the three never disagree on what "in order" means: every
 * document lives in a category of `docs/` and carries that category's counter.
 */

/** Hub-root files that belong to the hub itself; never a document to order. */
export const HUB_OWN_FILES: ReadonlySet<string> = new Set([
  "AGENTS.md",
  "README.md",
  "CLAUDE.md",
  "GEMINI.md",
]);

/** Folders of `docs/` with a contract of their own; their content is never reported. */
const EXEMPT_FOLDERS: readonly string[] = ["docs/decisions", "docs/tools", "docs/context"];

/** A category's index files, allowed at its root without a number. */
const CATEGORY_INDEX: ReadonlySet<string> = new Set(["README.md", "INDEX.md"]);

export interface NumberedCategory {
  folder: string;
  /** The word between the number and the slug: `NNN-<infix>-<slug>`. */
  infix: string;
  /** Extensions a single-file unit may use. */
  extensions: readonly string[];
  /** Whether a unit of several files may be a folder `NNN-<infix>-<slug>/`. */
  folderUnit: boolean;
}

export const NUMBERED_CATEGORIES: readonly NumberedCategory[] = [
  { folder: "docs/specs", infix: "spec", extensions: [".md"], folderUnit: false },
  { folder: "docs/plans", infix: "plan", extensions: [".md"], folderUnit: false },
  { folder: "docs/research", infix: "research", extensions: [".md"], folderUnit: true },
  { folder: "docs/reports", infix: "report", extensions: [".md"], folderUnit: true },
  { folder: "docs/manuals", infix: "manual", extensions: [".md"], folderUnit: true },
  {
    folder: "docs/diagrams",
    infix: "diagram",
    extensions: [".md", ".mmd", ".svg", ".html", ".png"],
    folderUnit: true,
  },
];

export const SCRIPTS_FOLDER = "docs/scripts";
export const PENDING_FOLDER = `${SCRIPTS_FOLDER}/pendientes`;
export const BUNDLE_NAME = /^\d{3,}-export-scripts-\d{4}-\d{2}-\d{2}$/;
const SLUG = "[a-z0-9][a-z0-9-]*";
const WORK = new RegExp(`^${SLUG}$`);

export type DocPathOrder =
  | { kind: "ordered" }
  /** Belongs to the hub or to a folder with its own contract. */
  | { kind: "exempt" }
  /** A document out of order; `expected` names where or how it should live. */
  | { kind: "unsorted"; expected: string }
  /** Not a document of the hub at all (runtime, code, a non-Markdown root file). */
  | { kind: "outside" };

/**
 * How a hub-relative path stands against the order of `docs/`.
 *
 * `free` are folders the hub declared as free: their content is exempt.
 */
export function classifyHubPath(
  path: string,
  options: { free?: readonly string[] } = {},
): DocPathOrder {
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean.includes("/")) {
    if (HUB_OWN_FILES.has(clean)) return { kind: "exempt" };
    return clean.toLowerCase().endsWith(".md")
      ? { kind: "unsorted", expected: "una categoría de docs/" }
      : { kind: "outside" };
  }
  if (!clean.startsWith("docs/")) return { kind: "outside" };
  if ([...EXEMPT_FOLDERS, ...(options.free ?? [])].some((folder) => within(clean, folder))) {
    return { kind: "exempt" };
  }
  const parts = clean.split("/");
  if (parts.length === 2) return { kind: "unsorted", expected: "una categoría de docs/" };
  const folder = `docs/${parts[1]}`;
  const rest = parts.slice(2);
  if (rest.length === 1 && CATEGORY_INDEX.has(rest[0] ?? "")) return { kind: "exempt" };
  if (folder === SCRIPTS_FOLDER) return classifyScript(rest);
  const category = NUMBERED_CATEGORIES.find((entry) => entry.folder === folder);
  if (category === undefined) {
    return {
      kind: "unsorted",
      expected: "una categoría del canon de docs/, o declarar la carpeta libre en [docs]",
    };
  }
  return isNumberedUnit(category, rest) ? { kind: "ordered" } : unsortedIn(category);
}

/** The shape a new document of this category must take. */
export function expectedShape(category: NumberedCategory): string {
  const file = `${category.folder}/NNN-${category.infix}-<slug>${category.extensions[0]}`;
  return category.folderUnit
    ? `${file} o la carpeta ${category.folder}/NNN-${category.infix}-<slug>/`
    : file;
}

export function numberedCategoryOf(path: string): NumberedCategory | undefined {
  return NUMBERED_CATEGORIES.find((entry) => within(path, entry.folder));
}

function isNumberedUnit(category: NumberedCategory, rest: readonly string[]): boolean {
  const head = rest[0] ?? "";
  const unit = new RegExp(`^\\d{3,}-${category.infix}-${SLUG}$`);
  if (rest.length === 1) {
    const extension = category.extensions.find((ext) => head.endsWith(ext));
    return extension !== undefined && unit.test(head.slice(0, -extension.length));
  }
  return category.folderUnit && unit.test(head);
}

function unsortedIn(category: NumberedCategory): DocPathOrder {
  return { kind: "unsorted", expected: expectedShape(category) };
}

function classifyScript(rest: readonly string[]): DocPathOrder {
  const [head = "", work, ...tail] = rest;
  if (BUNDLE_NAME.test(head) && rest.length > 1) return { kind: "ordered" };
  if (head === "pendientes" && work !== undefined && WORK.test(work) && tail.length > 0) {
    const last = tail[tail.length - 1] ?? "";
    if (last.endsWith(".sql")) return { kind: "ordered" };
  }
  return { kind: "unsorted", expected: `${PENDING_FOLDER}/<trabajo>/<archivo>.sql` };
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}
