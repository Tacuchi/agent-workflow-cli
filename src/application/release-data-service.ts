import type { EnvPort } from "../ports/env.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { PathsService } from "./paths-service.js";
import { relpath } from "./paths.js";
import {
  type GraduatedBundle,
  type StandaloneSql,
  listGraduatedBundles,
  listStandaloneSql,
} from "./release-data/bundles.js";
import { getDocsDir, getReleaseDir } from "./release-data/common.js";

export type { GraduatedBundle, StandaloneSql } from "./release-data/bundles.js";
export { listGraduatedBundles, listStandaloneSql } from "./release-data/bundles.js";

export interface ReleaseDataInput {
  sourceAlias?: string;
  includeGraduated?: boolean;
  /** Loose .sql at docs/scripts top level (export-scripts "source B"). */
  includeStandaloneSql?: boolean;
  verbose?: boolean;
}

export interface ReleaseDataOutput {
  source_alias: string | null;
  docs_root: string;
  release_root: string;
  graduated_bundles?: GraduatedBundle[];
  standalone_sql?: StandaloneSql[];
}

export interface ReleaseDataError {
  error: string;
}

export async function runReleaseData(
  fs: FileSystemPort,
  _env: EnvPort,
  paths: PathsService,
  input: ReleaseDataInput,
): Promise<ReleaseDataOutput | ReleaseDataError> {
  const cwd = paths.hubDir();
  const verbose = input.verbose ?? false;

  let docsRoot: string;
  let releaseRoot: string;
  try {
    docsRoot = await getDocsDir(fs, cwd, paths, input.sourceAlias);
    releaseRoot = await getReleaseDir(fs, cwd, paths, input.sourceAlias);
  } catch (e) {
    return { error: (e as Error).message };
  }

  const payload: ReleaseDataOutput = {
    source_alias: input.sourceAlias ?? null,
    docs_root: verbose ? docsRoot : relpath(docsRoot, cwd),
    release_root: verbose ? releaseRoot : relpath(releaseRoot, cwd),
  };

  const scanOpts: { sourceAlias?: string } = {};
  if (input.sourceAlias !== undefined) scanOpts.sourceAlias = input.sourceAlias;
  if (input.includeGraduated === true) {
    payload.graduated_bundles = await listGraduatedBundles(fs, cwd, paths, scanOpts);
  }
  if (input.includeStandaloneSql === true) {
    payload.standalone_sql = await listStandaloneSql(fs, cwd, paths, scanOpts);
  }
  return payload;
}
