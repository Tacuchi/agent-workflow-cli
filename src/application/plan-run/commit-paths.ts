import { join, resolve } from "node:path";
import type { FileSystemPort } from "../../ports/file-system.js";
import type { GitPort } from "../../ports/git.js";

export interface CommitDone {
  /** Alias of the source, or `hub`. */
  source: string;
  /** Where the paths were committed: the declared path, or the worktree chosen with --checkout. */
  checkout: string;
  branch: string | null;
  hash: string;
  message: string;
  /** As asked: hub-relative in the hub, checkout-relative in a source. */
  paths: string[];
}

export interface CommitFailure {
  code:
    | "COMMIT_MESSAGE_INVALID"
    | "COMMIT_PATHS_EMPTY"
    | "COMMIT_PATH_MISSING"
    | "COMMIT_PATH_UNCHANGED";
  message: string;
  action: string;
}

export type CommitResult<T> = { ok: true; value: T } | { ok: false; failure: CommitFailure };

export interface CommitTarget {
  source: string;
  checkout: string;
  /** Git prefix of `checkout` inside its repository (`projects/x/` for a nested hub; `""` at the root). */
  prefix: string;
  message: string;
  paths: readonly string[];
}

/**
 * Commits exactly the named paths in one call. The approval lives in the
 * conversation, so nothing is sealed or quoted back: what is checked is what
 * makes the commit wrong, a path that does not exist or one with nothing to
 * commit. Either refuses before git is touched.
 */
export async function commitPaths(
  git: GitPort,
  fs: FileSystemPort,
  input: CommitTarget,
): Promise<CommitResult<CommitDone>> {
  const message = input.message.trim();
  if (message === "") {
    return refuse(
      "COMMIT_MESSAGE_INVALID",
      "el mensaje de commit llegó vacío",
      "pasá --message <mensaje>",
    );
  }
  if (input.paths.length === 0) {
    return refuse(
      "COMMIT_PATHS_EMPTY",
      "no hay rutas que commitear",
      "nombrá las rutas exactas del cambio con --path",
    );
  }
  // git spells changed paths from its root, so a nested hub is looked up from
  // that root with its prefix in front.
  const gitRoot = resolve(
    input.checkout,
    input.prefix
      .split("/")
      .filter(Boolean)
      .map(() => "..")
      .join("/") || ".",
  );
  const dirty = new Set((await git.dirtyPaths(gitRoot)).map((entry) => entry.path));
  const paths = [...new Set(input.paths)].sort();
  for (const path of paths) {
    if (dirty.has(`${input.prefix}${path}`)) continue;
    if (!(await fs.exists(join(input.checkout, path)))) {
      return refuse(
        "COMMIT_PATH_MISSING",
        `'${path}' no existe en ${input.checkout}`,
        "nombrá rutas relativas al checkout que el cambio creó o modificó",
      );
    }
    return refuse(
      "COMMIT_PATH_UNCHANGED",
      `'${path}' no tiene cambios sin commit en ${input.checkout}`,
      "nombrá sólo rutas que el cambio modificó",
    );
  }
  const branch = (await git.currentBranch(input.checkout)) ?? null;
  const receipt = await git.commitPaths(input.checkout, message, paths);
  return {
    ok: true,
    value: {
      source: input.source,
      checkout: input.checkout,
      branch,
      hash: receipt.after,
      message,
      paths,
    },
  };
}

function refuse<T>(code: CommitFailure["code"], message: string, action: string): CommitResult<T> {
  return { ok: false, failure: { code, message, action } };
}
