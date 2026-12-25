import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { hubKey } from "../../src/domain/isolation-unit.js";

const cli = fileURLToPath(new URL("../../dist/cli/main.js", import.meta.url));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]): void {
  const result = spawnSync("git", args, { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

function tree() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "aw-source-boundary-")));
  roots.push(root);
  const home = join(root, "home");
  const mono = join(root, "mono");
  mkdirSync(join(home, ".workflow"), { recursive: true });
  mkdirSync(join(mono, "projects"), { recursive: true });
  git("init", "-q", mono);
  const hub = (path: string, source = ".", alias = "src", legacy = false) => {
    mkdirSync(join(path, ".workflow"), { recursive: true });
    writeFileSync(
      join(path, ".workflow", "agent-workflow.json"),
      '{"agent_workflow":1,"namespace":"workflow"}',
    );
    const marker = legacy ? "PROJECT" : "HUB";
    writeFileSync(
      join(path, "AGENTS.md"),
      `<!-- WORKFLOW-${marker}-START -->\n## Fuentes\n| Alias | Path | Rama principal |\n|---|---|---|\n| ${alias} | ${source} | main |\n<!-- WORKFLOW-${marker}-END -->\n`,
    );
    return path;
  };
  const register = (...hubs: string[]) =>
    writeFileSync(
      join(home, ".workflow", "hubs.json"),
      JSON.stringify({ version: 1, roots: hubs }),
    );
  const run = (cwd: string, args = ["status"], input?: string) => {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd,
      env: { ...process.env, HOME: home, USERPROFILE: home, AW_NAMESPACE: "workflow" },
      encoding: "utf8",
      ...(input !== undefined ? { input } : {}),
    });
    return {
      status: result.status,
      body: JSON.parse(result.stdout),
      text: result.stdout + result.stderr,
    };
  };
  const worktree = (path: string) => {
    git(
      "-C",
      mono,
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@test",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "initial",
    );
    git("-C", mono, "worktree", "add", "-q", "--detach", path);
    return path;
  };
  return { root, home, mono, hub, register, run, worktree };
}

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      for (const [name, contents] of Object.entries(snapshot(path))) {
        result[join(entry.name, name)] = contents;
      }
    } else result[entry.name] = readFileSync(path, "utf8");
  }
  return result;
}

it("status in a non-hub sibling stays implicit and does not read the registered hub", () => {
  const { mono, hub, register, run } = tree();
  const owner = hub(join(mono, "projects", "owner"));
  const sibling = join(mono, "projects", "owner-other");
  mkdirSync(sibling);
  register(owner);
  const before = snapshot(owner);
  const result = run(sibling);
  expect(result.status, result.text).toBe(0);
  expect(result.body.hub).toMatchObject({ root: sibling, mode: "implicit" });
  expect(snapshot(owner)).toEqual(before);
  expect(readdirSync(sibling)).toEqual([]);
});

it("a publication in a non-hub sibling refuses and leaves the other hub byte-identical", () => {
  const { mono, hub, register, run } = tree();
  const owner = hub(join(mono, "projects", "owner"));
  const sibling = join(mono, "projects", "sibling");
  mkdirSync(sibling);
  register(owner);
  const before = snapshot(owner);
  const result = run(sibling, ["next-number", "docs/research", "--publish", "note.md"], "# Note\n");
  expect(result.status, result.text).toBe(1);
  expect(result.body.error.code).toBe("HUB_ABSENT");
  expect(snapshot(owner)).toEqual(before);
  expect(readdirSync(sibling)).toEqual([]);
});

it("the nearest own hub wins from a subfolder, and a nested repository goes to the hub declaring it", () => {
  const { root, mono, hub, register, run } = tree();
  const outer = hub(join(mono, "projects", "outer"));
  const inner = hub(join(outer, "inner"));
  const child = join(inner, "nested-repo", "src");
  mkdirSync(child, { recursive: true });
  git("init", "-q", join(inner, "nested-repo"));
  const claimant = hub(join(root, "claimant"), join(inner, "nested-repo"));
  register(outer, claimant);
  const own = join(inner, "docs");
  mkdirSync(own);
  for (const [cwd, expected] of [
    [own, inner],
    [child, claimant],
  ] as const) {
    const result = run(cwd);
    expect(result.status, result.text).toBe(0);
    expect(result.body.hub.root).toBe(expected);
  }
});

it("a declared source and its descendants resolve by path, including a symlink", () => {
  const { root, mono, hub, register, run } = tree();
  const source = join(mono, "services", "app");
  const child = join(source, "src");
  mkdirSync(child, { recursive: true });
  const owner = hub(join(root, "hub"), source);
  register(owner);
  const link = join(root, "source-link");
  symlinkSync(source, link);
  for (const cwd of [source, child, join(link, "src")]) {
    const result = run(cwd);
    expect(result.status, result.text).toBe(0);
    expect(result.body.hub.root).toBe(owner);
  }
});

it("a declared parent covers descendants but does not claim a nested repository", () => {
  const { root, mono, hub, register, run } = tree();
  const parent = join(mono, "projects");
  const child = join(parent, "project");
  const nested = join(parent, "independent");
  mkdirSync(child);
  mkdirSync(nested);
  git("init", "-q", nested);
  const owner = hub(join(root, "hub"), parent);
  register(owner);
  const result = run(child);
  expect(result.status, result.text).toBe(0);
  expect(result.body.hub.root).toBe(owner);
  const separate = run(nested);
  expect(separate.status, separate.text).toBe(0);
  expect(separate.body.hub).toMatchObject({ root: nested, mode: "implicit" });
});

it("disjoint sources in one Git repository resolve only to their respective hubs", () => {
  const { root, mono, hub, register, run } = tree();
  const sourceA = join(mono, "projects", "a");
  const sourceB = join(mono, "projects", "b");
  mkdirSync(sourceA);
  mkdirSync(sourceB);
  const a = hub(join(root, "a"), sourceA);
  const b = hub(join(root, "b"), sourceB);
  register(a, b);
  for (const [source, owner] of [
    [sourceA, a],
    [sourceB, b],
  ] as const) {
    const result = run(source);
    expect(result.status, result.text).toBe(0);
    expect(result.body.hub.root).toBe(owner);
  }
});

it("two hubs claiming the same source refuse reads and writes until --hub selects one", () => {
  const { root, mono, hub, register, run } = tree();
  const source = join(mono, "projects", "source");
  mkdirSync(source);
  const a = hub(join(root, "a"), source);
  const b = hub(join(root, "b"), source);
  register(a, b);
  for (const args of [["status"], ["next-number", "docs/research", "--publish", "note.md"]]) {
    const result = run(source, args, "# Note\n");
    expect(result.status, result.text).not.toBe(0);
    expect(result.body.error.code).toBe("HUB_AMBIGUOUS");
  }
  expect(existsSync(join(a, "docs"))).toBe(false);
  expect(existsSync(join(b, "docs"))).toBe(false);
  expect(run(source, ["status", "--hub", b]).body.hub.root).toBe(b);
});

it("an isolation worktree keeps its hub and source alias when another hub shares Git", () => {
  const { root, home, mono, hub, register, run, worktree } = tree();
  const source = join(mono, "projects", "source");
  const other = join(mono, "projects", "other");
  mkdirSync(source);
  mkdirSync(other);
  const a = hub(join(root, "a"), source, "app");
  const b = hub(join(root, "b"), other, "app");
  register(a, b);
  const unit = worktree(join(home, ".workflow", "worktrees", hubKey(a), "app", "work"));
  mkdirSync(join(unit, "src"));
  const result = run(join(unit, "src"));
  expect(result.status, result.text).toBe(0);
  expect(result.body.hub.root).toBe(a);
  const published = run(unit, ["next-number", "docs/research", "--publish", "note.md"], "# Note\n");
  expect(published.status, published.text).toBe(0);
  expect(existsSync(join(a, "docs/research/001-note.md"))).toBe(true);
  expect(existsSync(join(b, "docs"))).toBe(false);
});

it("a linked checkout resolves to the hub only where the source sits in it", () => {
  const { root, mono, hub, register, run, worktree } = tree();
  mkdirSync(join(mono, "projects", "app"));
  const owner = hub(join(root, "hub"), join(mono, "projects", "app"));
  register(owner);
  const linked = worktree(join(root, "linked"));
  const copy = join(linked, "projects", "app", "src");
  const sibling = join(linked, "projects", "sibling");
  mkdirSync(copy, { recursive: true });
  mkdirSync(sibling);
  const inside = run(copy);
  expect(inside.status, inside.text).toBe(0);
  expect(inside.body.hub.root).toBe(owner);
  for (const cwd of [linked, sibling]) {
    const outside = run(cwd);
    expect(outside.status, outside.text).toBe(0);
    expect(outside.body.hub).toMatchObject({ root: cwd, mode: "implicit" });
  }
});

it("an isolation worktree with a different hub key or undeclared alias cannot borrow a hub", () => {
  const { root, home, mono, hub, register, run, worktree } = tree();
  const owner = hub(join(root, "hub"), mono, "app");
  register(owner);
  for (const [key, alias] of [
    [hubKey(owner), "other"],
    [hubKey(join(root, "other")), "app"],
  ] as const) {
    const unit = worktree(join(home, ".workflow", "worktrees", key, alias, "work"));
    const result = run(unit);
    expect(result.status, result.text).toBe(0);
    expect(result.body.hub).toMatchObject({ root: unit, mode: "implicit" });
  }
});

it("isolation ownership survives a hub move recorded in previous_keys", () => {
  const { root, home, mono, hub, register, run, worktree } = tree();
  const owner = hub(join(root, "hub"), mono, "app");
  register(owner);
  const previousKey = hubKey(join(root, "old-hub"));
  writeFileSync(
    join(owner, ".workflow", "local.json"),
    JSON.stringify({ version: 1, sources: {}, previous_keys: [previousKey] }),
  );
  const unit = worktree(join(home, ".workflow", "worktrees", previousKey, "app", "work"));
  const result = run(unit);
  expect(result.status, result.text).toBe(0);
  expect(result.body.hub.root).toBe(owner);
});

it("--hub refuses a linked checkout of a declared source", () => {
  const { root, mono, hub, register, run, worktree } = tree();
  const owner = hub(join(root, "hub"), mono);
  register(owner);
  const linked = worktree(join(root, "linked"));
  const result = run(linked, ["status", "--hub", linked]);
  expect(result.status).not.toBe(0);
  expect(result.body.error.code).toBe("HUB_INVALID");
});

it("a legacy hub declaring its own folder does not demand migration in a sibling", () => {
  const { mono, hub, register, run } = tree();
  const owner = hub(join(mono, "projects", "owner"), ".", "src", true);
  const sibling = join(mono, "projects", "sibling");
  mkdirSync(sibling);
  register(owner);
  const result = run(sibling);
  expect(result.status, result.text).toBe(0);
  expect(result.body.hub).toMatchObject({ root: sibling, mode: "implicit" });
});
