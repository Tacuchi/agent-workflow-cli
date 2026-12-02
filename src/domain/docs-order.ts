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
const PENDING_NAME = "pendientes";
/** A bundle folder of `docs/scripts/`: modern, legacy per-session or named. */
const BUNDLE_DIR = /^\d{3,}-[a-z0-9]/;
const SLUG = "[a-z0-9][a-z0-9-]*";
const WORK = new RegExp(`^${SLUG}$`);

/**
 * Where the categories live in one hub: the tool's defaults, moved where the
 * hub's `[docs]` canon says, plus the folders it declared free.
 */
export interface DocsLayout {
  categories: readonly NumberedCategory[];
  scripts: string;
  free: readonly string[];
}

export const DEFAULT_DOCS_LAYOUT: DocsLayout = {
  categories: NUMBERED_CATEGORIES,
  scripts: SCRIPTS_FOLDER,
  free: [],
};

/**
 * The layout of a hub whose canon moved some categories: `moved` maps a
 * default folder (`docs/manuals`) to where this hub keeps it.
 */
export function docsLayout(
  moved: Readonly<Record<string, string>>,
  free: readonly string[] = [],
): DocsLayout {
  return {
    categories: NUMBERED_CATEGORIES.map((category) => ({
      ...category,
      folder: moved[category.folder] ?? category.folder,
    })),
    scripts: moved[SCRIPTS_FOLDER] ?? SCRIPTS_FOLDER,
    free,
  };
}

export type DocPathOrder =
  | { kind: "ordered" }
  /** Belongs to the hub or to a folder with its own contract. */
  | { kind: "exempt" }
  /** A document out of order; `expected` names where or how it should live. */
  | { kind: "unsorted"; expected: string }
  /** Not a document of the hub at all (runtime, code, a non-Markdown root file). */
  | { kind: "outside" };

/** How a hub-relative path stands against the order of `docs/` in this layout. */
export function classifyHubPath(
  path: string,
  layout: DocsLayout = DEFAULT_DOCS_LAYOUT,
): DocPathOrder {
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean.includes("/")) {
    if (HUB_OWN_FILES.has(clean)) return { kind: "exempt" };
    return clean.toLowerCase().endsWith(".md")
      ? { kind: "unsorted", expected: "una categoría de docs/" }
      : { kind: "outside" };
  }
  if ([...EXEMPT_FOLDERS, ...layout.free].some((folder) => within(clean, folder))) {
    return { kind: "exempt" };
  }
  const inCanon = classifyInCanon(clean, layout);
  if (inCanon !== null) return inCanon;
  if (!clean.startsWith("docs/")) return { kind: "outside" };
  if (clean.split("/").length === 2)
    return { kind: "unsorted", expected: "una categoría de docs/" };
  return {
    kind: "unsorted",
    expected: "una categoría del canon de docs/, o declarar la carpeta libre en [docs]",
  };
}

/** A path inside a numbered category or the scripts folder; null for anything else. */
function classifyInCanon(path: string, layout: DocsLayout): DocPathOrder | null {
  const category = categoryOf(path, layout);
  const folder = category?.folder ?? (within(path, layout.scripts) ? layout.scripts : null);
  if (folder === null) return null;
  const rest = path.slice(folder.length + 1).split("/");
  if (rest.length === 1 && CATEGORY_INDEX.has(rest[0] ?? "")) return { kind: "exempt" };
  if (category === undefined) return classifyScript(rest, layout.scripts);
  return isNumberedUnit(category, rest) ? { kind: "ordered" } : unsortedIn(category);
}

/** Whether a folder only groups others, so a walk must go inside it rather than judge it. */
export function isContainerFolder(path: string, layout: DocsLayout = DEFAULT_DOCS_LAYOUT): boolean {
  if (path === `${layout.scripts}/${PENDING_NAME}`) return true;
  const roots = [...layout.categories.map((category) => category.folder), layout.scripts];
  return roots.some((root) => root === path || root.startsWith(`${path}/`));
}

/** The shape a new document of this category must take. */
export function expectedShape(category: NumberedCategory): string {
  const file = `${category.folder}/NNN-${category.infix}-<slug>${category.extensions[0]}`;
  return category.folderUnit
    ? `${file} o la carpeta ${category.folder}/NNN-${category.infix}-<slug>/`
    : file;
}

export function numberedCategoryOf(
  path: string,
  layout: DocsLayout = DEFAULT_DOCS_LAYOUT,
): NumberedCategory | undefined {
  return categoryOf(path, layout);
}

function categoryOf(path: string, layout: DocsLayout): NumberedCategory | undefined {
  return layout.categories
    .filter((entry) => path.startsWith(`${entry.folder}/`))
    .sort((left, right) => right.folder.length - left.folder.length)[0];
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

function classifyScript(rest: readonly string[], scripts: string): DocPathOrder {
  const [head = "", work, ...tail] = rest;
  if (BUNDLE_DIR.test(head) && rest.length > 1) return { kind: "ordered" };
  if (head === PENDING_NAME && work !== undefined && WORK.test(work) && tail.length > 0) {
    const last = tail[tail.length - 1] ?? "";
    if (last.endsWith(".sql")) return { kind: "ordered" };
  }
  return { kind: "unsorted", expected: `${scripts}/${PENDING_NAME}/<trabajo>/<archivo>.sql` };
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}
