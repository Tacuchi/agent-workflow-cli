import { basename } from "node:path";
import { EXPORT_CATEGORIES } from "../../src/application/export-service.js";
import { DEFAULT_CORE_DOCS_CANON } from "../../src/domain/docs-canon.js";

/**
 * The docs/ folders the CLI writes by default: the core document graph and one
 * per export category, each in the `docs/` folder of its own name.
 */
export function cliDocsFolders(): string[] {
  return [
    ...Object.values(DEFAULT_CORE_DOCS_CANON).map((dir) => basename(dir)),
    ...EXPORT_CATEGORIES,
  ];
}
