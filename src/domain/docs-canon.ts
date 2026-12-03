/**
 * The fixed folders of the documentary graph.
 *
 * Research, specs and plans form a graph consumed by lifecycle operations, and
 * decision notes amend it. Their folders live in a dependency-free domain
 * module so every reader names the same locations without recreating a literal.
 */
export const DEFAULT_CORE_DOCS_CANON = {
  research: "docs/research",
  spec: "docs/specs",
  plan: "docs/plans",
} as const;

/** Where the decision notes that amend a spec's effective contract live. */
export const DECISIONS_FOLDER = "docs/decisions";

export type CoreDocsCategory = keyof typeof DEFAULT_CORE_DOCS_CANON;

export type CoreDocsCanon = Readonly<Record<CoreDocsCategory, string>>;

export type CoreDocumentKind = "spec" | "plan";

/** A safe, already-relative core document path belongs to spec or plan. */
export function coreDocumentKindForPath(
  path: string,
  canon: Pick<CoreDocsCanon, CoreDocumentKind> = DEFAULT_CORE_DOCS_CANON,
): CoreDocumentKind | null {
  const normalized = path.split("\\").join("/");
  if (!normalized.endsWith(".md")) return null;
  if (normalized.startsWith(`${canon.spec}/`)) return "spec";
  if (normalized.startsWith(`${canon.plan}/`)) return "plan";
  return null;
}

export function coreDocumentLocations(
  canon: Pick<CoreDocsCanon, CoreDocumentKind> = DEFAULT_CORE_DOCS_CANON,
): string {
  return `${canon.spec} o ${canon.plan}`;
}
