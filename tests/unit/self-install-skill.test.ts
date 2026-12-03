import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PathsService } from "../../src/application/paths-service.js";
import {
  CLAUDE_PLUGIN_BUNDLE_ROOT,
  COMMAND_SKILL_MARKER,
  SKILL_DIR_NAME,
  retiredCommandPaths,
  selfInstallSkill,
} from "../../src/application/self/install-skill.js";
import { INSTALL_TARGETS, TARGET_ROOTS } from "../../src/application/self/install-targets.js";
import type { ParsedArgs } from "../../src/cli/parser.js";
import type { CliContext } from "../../src/cli/types.js";
import { HOST_INSTALL_TARGETS, harnessByInstallTarget } from "../../src/domain/harnesses.js";
import type { FileSystemPort } from "../../src/ports/file-system.js";
import type { ProcessPort } from "../../src/ports/process.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import type { ResolvedRuntime } from "../../src/runtime/types.js";
import { FakeEnv } from "../helpers/fake-env.js";
import { FakeProcess } from "../helpers/fake-process.js";
import { NoScanFs as RealFs } from "../helpers/real-fs.js";

function buildArgs(values: Record<string, string>, flags: string[]): ParsedArgs {
  return {
    rest: ["install-skill"],
    plugin: {},
    flags: new Set(flags),
    values: new Map(Object.entries(values)),
    valuesMulti: new Map(),
  };
}

function buildCtx(home: string, fs: FileSystemPort, process: ProcessPort): CliContext {
  const ns = normalizeNamespace("agent-workflow");
  const paths = new PathsService(ns, home, home);
  const runtime: ResolvedRuntime = {
    packageName: "@tacuchi/agent-workflow-cli",
    binName: "agent-workflow",
    source: "default",
  };
  return {
    fs,
    env: new FakeEnv(home),
    process,
    git: {} as never,
    namespace: { namespace: ns, source: "default" },
    runtime,
    paths,
  };
}

const validSkillContent = `---
name: agent-workflow
description: Universal skill for the agent-workflow CLI.
version: 1.1.0
---

# agent-workflow
Body.
`;

async function makeFakeRepo(root: string, withFrontmatter = true): Promise<void> {
  await mkdir(join(root, "references"), { recursive: true });
  await mkdir(join(root, ".git"), { recursive: true });
  await writeFile(
    join(root, "SKILL.md"),
    withFrontmatter ? validSkillContent : "# no frontmatter\n",
    "utf8",
  );
  await writeFile(join(root, "README.md"), "# readme\n", "utf8");
  await writeFile(join(root, "references/session-mgmt.md"), "# session-mgmt\n", "utf8");
  await writeFile(join(root, ".git/HEAD"), "ref: refs/heads/main\n", "utf8");
}

// Bundle commands fixture: two commands/*.md with the Claude binding
// (frontmatter description/argument-hint/allowed-tools) + bundle-relative
// `../…` references, a README.md that must NEVER be installed as a command,
// and the loops tree (LOOP.md — not SKILL.md, not indexable).
const QUICK_COMMAND = `---
description: Lightweight shortcut for scoped work. Starts quick-loop.
argument-hint: <prompt with the scoped task>
allowed-tools:
  [
    "Bash",
  ]
---

# quick — trampoline

Run \`aw context plan --command quick --root "\${CLAUDE_PLUGIN_ROOT}/skills/w"\`. Read \`../loops/quick-loop/LOOP.md\`, consult \`../harness/HARNESS.md\`, and follow the loop taking \`$ARGUMENTS\` as the task.
`;

function portablePath(path: string): string {
  return path.split("\\").join("/");
}

async function seedCommandsFixture(root: string): Promise<void> {
  await mkdir(join(root, "commands"), { recursive: true });
  await mkdir(join(root, "loops/quick-loop"), { recursive: true });
  await mkdir(join(root, "harness"), { recursive: true });
  await writeFile(join(root, "commands/quick.md"), QUICK_COMMAND, "utf8");
  await writeFile(
    join(root, "commands/status.md"),
    '---\ndescription: Read-only dashboard with "quotes" and \\backslash.\n---\n\n# status\n\nRun `aw status` with `$ARGUMENTS`.\nBody edge cases: path C:\\temp and a """triple""" run.\n',
    "utf8",
  );
  await writeFile(join(root, "commands/README.md"), "# commands index\n", "utf8");
  await writeFile(
    join(root, "loops/quick-loop/LOOP.md"),
    "---\nname: quick-loop\ndescription: Quick loop.\n---\n\n# quick-loop\n",
    "utf8",
  );
  await writeFile(join(root, "harness/HARNESS.md"), "# harness binding\n", "utf8");
}

describe("splitCommandDoc", () => {
  it("parses plain, quoted and block-scalar descriptions", async () => {
    const { splitCommandDoc } = await import("../../src/application/self/install-skill.js");
    expect(splitCommandDoc("---\ndescription: plain one\n---\n\nbody\n")).toEqual({
      description: "plain one",
      body: "body\n",
    });
    expect(
      splitCommandDoc('---\ndescription: "quoted: with colon"\n---\n\nbody\n').description,
    ).toBe("quoted: with colon");
    expect(
      splitCommandDoc(
        "---\ndescription: >-\n  folded line one\n  and two\nargument-hint: x\n---\n\nbody\n",
      ).description,
    ).toBe("folded line one and two");
    expect(splitCommandDoc("no frontmatter\n")).toEqual({
      description: null,
      body: "no frontmatter\n",
    });
  });
});

describe("selfInstallSkill", () => {
  let workdir: string;
  let home: string;
  let source: string;

  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), "aw-skill-test-"));
    home = join(workdir, "home");
    source = join(workdir, "source");
    await mkdir(home, { recursive: true });
    await makeFakeRepo(source);
  });

  afterEach(async () => {
    await rm(workdir, { recursive: true, force: true });
  });

  it.each([...HOST_INSTALL_TARGETS])(
    "instalar %s retira por nombre la copia de workspace-init, aunque perdió su marcador",
    async (target) => {
      const stale = retiredCommandPaths(target, home);
      expect(stale.length).toBeGreaterThan(0);
      for (const path of stale) {
        await mkdir(path.endsWith(".md") || path.endsWith(".toml") ? join(path, "..") : path, {
          recursive: true,
        });
        await writeFile(
          path.endsWith(".md") || path.endsWith(".toml") ? path : join(path, "SKILL.md"),
          "---\nname: workspace-init\n---\ncopia vieja sin marcador\n",
        );
      }
      await seedCommandsFixture(source);
      const ctx = buildCtx(home, new RealFs(), new FakeProcess());
      const result = await selfInstallSkill(buildArgs({ from: source, target }, []), ctx);
      expect(result.ok).toBe(true);
      for (const path of stale) expect(await new RealFs().exists(path), path).toBe(false);
    },
  );

  it.each([...INSTALL_TARGETS])(
    "instalar %s informa y preserva un design ajeno en su raíz",
    async (target) => {
      const path = join(home, ...TARGET_ROOTS[target], "design");
      await mkdir(path, { recursive: true });
      await writeFile(
        join(path, "SKILL.md"),
        "---\nname: design\n---\ncontenido propio del usuario\n",
      );
      const ctx = buildCtx(home, new RealFs(), new FakeProcess());
      const args = buildArgs({ target, from: source }, ["--skill-only"]);
      const first = await selfInstallSkill(args, ctx);
      expect(first.ok).toBe(true);
      expect(first.data?.dests[0]?.retired_design).toEqual(
        expect.arrayContaining([expect.objectContaining({ path, status: "preserved" })]),
      );
      expect(await readFile(join(path, "SKILL.md"), "utf8")).toContain(
        "contenido propio del usuario",
      );
      const again = await selfInstallSkill(
        buildArgs({ target, from: source }, ["--force", "--skill-only"]),
        ctx,
      );
      expect(again.data?.dests[0]?.retired_design).toEqual(
        expect.arrayContaining([expect.objectContaining({ path, status: "preserved" })]),
      );
      expect(await readFile(join(path, "SKILL.md"), "utf8")).toContain(
        "contenido propio del usuario",
      );
    },
  );

  it("inspecciona además la raíz legacy de Crush y preserva sus bytes ajenos", async () => {
    const path = join(home, ".crush/skills/design");
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "SKILL.md"), "---\nname: design\n---\nlegado ajeno\n");
    const result = await selfInstallSkill(
      buildArgs({ target: "crush", from: source }, ["--skill-only"]),
      buildCtx(home, new RealFs(), new FakeProcess()),
    );
    expect(result.data?.dests[0]?.retired_design).toEqual(
      expect.arrayContaining([expect.objectContaining({ path, status: "preserved" })]),
    );
    expect(await readFile(join(path, "SKILL.md"), "utf8")).toContain("legado ajeno");
  });

  it("--target=all instala en TODOS los hosts del catálogo y en ningún destino compartido", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const args = buildArgs({ from: source, target: "all" }, ["--confirm-all"]);

    const result = await selfInstallSkill(args, ctx);

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    if (result.ok && result.data) {
      expect(result.data.status).toBe("installed");
      expect(result.data.source_kind).toBe("path");
      expect(result.data.dests.map((d) => d.target)).toEqual([...HOST_INSTALL_TARGETS]);
      // `agents` es destino compartido: `all` no lo toca (se pide explícito).
      expect(result.data.dests.map((d) => d.target)).not.toContain("agents");
      const claudeDest = result.data.dests.find((d) => d.target === "claude");
      const codexDest = result.data.dests.find((d) => d.target === "codex");
      const opencodeDest = result.data.dests.find((d) => d.target === "opencode");
      const geminiDest = result.data.dests.find((d) => d.target === "gemini");
      const crushDest = result.data.dests.find((d) => d.target === "crush");
      expect(claudeDest?.dest).toBe(join(home, ".claude/skills", SKILL_DIR_NAME));
      expect(codexDest?.dest).toBe(join(home, ".codex/skills", SKILL_DIR_NAME));
      expect(opencodeDest?.dest).toBe(join(home, ".opencode/skills", SKILL_DIR_NAME));
      // agy 1.2.x reads its global skills from ~/.gemini/config/skills only.
      expect(geminiDest?.dest).toBe(join(home, ".gemini/config/skills", SKILL_DIR_NAME));
      // Crush global skills root is XDG (~/.config/crush/skills) on every OS;
      // ~/.crush/skills is a dead root crush never reads (v0.81.0 load.go).
      expect(crushDest?.dest).toBe(join(home, ".config/crush/skills", SKILL_DIR_NAME));
      expect(claudeDest?.overwrote_existing).toBe(false);
      expect(codexDest?.overwrote_existing).toBe(false);
      expect(claudeDest?.files_copied).toBeGreaterThan(0);
      expect(codexDest?.files_copied).toBeGreaterThan(0);
      expect(opencodeDest?.files_copied).toBeGreaterThan(0);
    }

    const claudeSkill = await readFile(
      join(home, ".claude/skills", SKILL_DIR_NAME, "SKILL.md"),
      "utf8",
    );
    const codexSkill = await readFile(
      join(home, ".codex/skills", SKILL_DIR_NAME, "SKILL.md"),
      "utf8",
    );
    expect(claudeSkill).toContain("name: agent-workflow");
    expect(codexSkill).toContain("name: agent-workflow");

    // .git should NOT be copied (in either target)
    expect(await fs.exists(join(home, ".claude/skills", SKILL_DIR_NAME, ".git"))).toBe(false);
    expect(await fs.exists(join(home, ".codex/skills", SKILL_DIR_NAME, ".git"))).toBe(false);
  });

  // Single-target install: only its own root gets the skill, no sibling host.
  // Field-wise dest assertions (dest entries also carry status/files_copied/…).
  it.each([
    ["claude", ".claude/skills", ".codex/skills"],
    ["codex", ".codex/skills", ".claude/skills"],
    ["warp", ".warp/skills", ".claude/skills"],
    ["oz", ".agents/skills", ".warp/skills"],
  ] as const)("--target=%s installs only under %s", async (target, root, otherRoot) => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());

    const result = await selfInstallSkill(buildArgs({ from: source, target }, []), ctx);

    expect(result.ok).toBe(true);
    if (result.ok && result.data) {
      expect(result.data.dests).toHaveLength(1);
      expect(result.data.dests[0]?.target).toBe(target);
      expect(result.data.dests[0]?.dest).toBe(join(home, root, SKILL_DIR_NAME));
    }
    expect(await fs.exists(join(home, root, SKILL_DIR_NAME))).toBe(true);
    expect(await fs.exists(join(home, otherRoot, SKILL_DIR_NAME))).toBe(false);
  });

  it("skill-as-command (codex): sintetiza w-<cmd>/SKILL.md con refs reescritas y barre w-* previos", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    // Leftover of the previous model (loop flatten ≤v18) that must be swept:
    // fingerprint = dir `w-<name>` with frontmatter `name: <name>`.
    await mkdir(join(home, ".codex/skills/w-quick-loop"), { recursive: true });
    await writeFile(
      join(home, ".codex/skills/w-quick-loop/SKILL.md"),
      "---\nname: quick-loop\ndescription: stale flatten copy\n---\n",
      "utf8",
    );
    // FOREIGN skill whose name merely shares the prefix (name == dir): preserved.
    await mkdir(join(home, ".codex/skills/w-scraper"), { recursive: true });
    await writeFile(
      join(home, ".codex/skills/w-scraper/SKILL.md"),
      "---\nname: w-scraper\ndescription: user skill\n---\n",
      "utf8",
    );
    // Inert commands dir written by ≤v18 — Codex never read it; cleaned up.
    await mkdir(join(home, ".codex/commands/w"), { recursive: true });
    await writeFile(join(home, ".codex/commands/w/quick.md"), "stale\n", "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "codex" }, []), ctx);

    expect(result.ok).toBe(true);
    if (result.ok && result.data) {
      const dest = result.data.dests[0];
      expect(dest?.command_skills).toBe(2); // quick + status; README excluded
      expect(dest?.command_skills_warnings).toBeUndefined();
      // Codex has no commands dir: installs synthesized skills and says so.
      expect(dest?.user_commands_dest).toBeUndefined();
      expect(dest?.user_commands_warning).toContain("skill-as-command");
      expect(dest?.cleaned_legacy).toContain(join(home, ".codex/commands/w"));
    }

    const synth = await readFile(join(home, ".codex/skills/w-quick/SKILL.md"), "utf8");
    expect(synth).toContain("name: w-quick");
    expect(synth).toContain("Lightweight shortcut for scoped work");
    // Bundle-relative reference rewritten to resolve from the sibling skill.
    expect(synth).toContain("../w/loops/quick-loop/LOOP.md");
    expect(synth).toContain("../w/harness/HARNESS.md");
    expect(synth).not.toContain("`../loops/");
    expect(synth).toContain(`--root "${portablePath(join(home, ".codex/skills/w"))}"`);
    expect(synth).not.toContain(CLAUDE_PLUGIN_BUNDLE_ROOT);
    // The wrapper explains the $ARGUMENTS binding for hosts without substitution.
    expect(synth).toContain("$ARGUMENTS");
    // Ownership-aware sweep: the old flatten disappears, the foreign skill
    // `w-scraper` is preserved; the bundle stays intact.
    expect(await fs.exists(join(home, ".codex/skills/w-quick-loop"))).toBe(false);
    expect(await fs.exists(join(home, ".codex/skills/w-scraper"))).toBe(true);
    expect(await fs.exists(join(home, ".codex/skills/w/loops/quick-loop/LOOP.md"))).toBe(true);
    expect(await fs.exists(join(home, ".codex/skills/w/harness/HARNESS.md"))).toBe(true);
    expect(await fs.exists(join(home, ".codex/commands/w"))).toBe(false);

    // Re-installing sweeps and regenerates our own wrappers (marker) without touching foreign ones.
    const again = await selfInstallSkill(
      buildArgs({ from: source, target: "codex" }, ["--force"]),
      ctx,
    );
    expect(again.ok).toBe(true);
    expect(await fs.exists(join(home, ".codex/skills/w-quick/SKILL.md"))).toBe(true);
    expect(await fs.exists(join(home, ".codex/skills/w-scraper"))).toBe(true);
  });

  it("--skill-only omite los wrappers: ni skills sintetizadas (codex) ni commands dir (claude)", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());

    const codex = await selfInstallSkill(
      buildArgs({ from: source, target: "codex" }, ["--skill-only"]),
      ctx,
    );
    const claude = await selfInstallSkill(
      buildArgs({ from: source, target: "claude" }, ["--skill-only"]),
      ctx,
    );

    expect(codex.ok).toBe(true);
    expect(claude.ok).toBe(true);
    if (codex.ok && codex.data) {
      expect(codex.data.dests[0]?.command_skills).toBeUndefined();
    }
    expect(await fs.exists(join(home, ".codex/skills/w"))).toBe(true);
    expect(await fs.exists(join(home, ".codex/skills/w-quick"))).toBe(false);
    expect(await fs.exists(join(home, ".claude/commands/w"))).toBe(false);
  });

  it("skill-as-command (warp + oz + gemini): mismas skills sintetizadas junto al bundle", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());

    const warp = await selfInstallSkill(buildArgs({ from: source, target: "warp" }, []), ctx);
    const oz = await selfInstallSkill(buildArgs({ from: source, target: "oz" }, []), ctx);
    const gemini = await selfInstallSkill(buildArgs({ from: source, target: "gemini" }, []), ctx);

    expect(warp.ok).toBe(true);
    expect(oz.ok).toBe(true);
    expect(gemini.ok).toBe(true);
    expect(await fs.exists(join(home, ".warp/skills/w-quick/SKILL.md"))).toBe(true);
    expect(await fs.exists(join(home, ".agents/skills/w-status/SKILL.md"))).toBe(true);
    // Antigravity (agy) reads no commands dir: its command surface is the
    // synthesized skills in ~/.gemini/config/skills; the TOML remains only as
    // legacy Gemini CLI compat.
    expect(await fs.exists(join(home, ".gemini/config/skills/w-quick/SKILL.md"))).toBe(true);
    expect(await fs.exists(join(home, ".gemini/commands/w/quick.toml"))).toBe(true);
  });

  it("native wrappers: adapt dialect and resolve bundle-relative references", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());

    for (const target of ["gemini", "opencode", "crush"]) {
      const result = await selfInstallSkill(buildArgs({ from: source, target }, []), ctx);
      expect(result.ok).toBe(true);
    }

    // Gemini: /w:quick via ~/.gemini/commands/w/quick.toml, $ARGUMENTS → {{args}}.
    const toml = await readFile(join(home, ".gemini/commands/w/quick.toml"), "utf8");
    expect(toml).toContain(
      'description = "Lightweight shortcut for scoped work. Starts quick-loop."',
    );
    expect(toml).toContain('prompt = """');
    expect(toml).toContain("{{args}}");
    expect(toml).not.toContain("$ARGUMENTS");
    expect(toml).toContain("../../config/skills/w/loops/quick-loop/LOOP.md");
    expect(toml).toContain("../../config/skills/w/harness/HARNESS.md");
    expect(toml).toContain(`--root "${portablePath(join(home, ".gemini/config/skills/w"))}"`);
    expect(toml).not.toContain(CLAUDE_PLUGIN_BUNDLE_ROOT);
    // TOML escapes: the description's quotes and backslash survive.
    const statusToml = await readFile(join(home, ".gemini/commands/w/status.toml"), "utf8");
    expect(statusToml).toContain(
      'description = "Read-only dashboard with \\"quotes\\" and \\\\backslash."',
    );
    // And in the BODY (multi-line basic string): backslash escaped and every
    // run of `"""` neutralized so it can't close the string.
    expect(statusToml).toContain("path C:\\\\temp");
    expect(statusToml).toContain('""\\"triple""\\"');

    // OpenCode: /w/quick via ~/.opencode/command/w/quick.md — description only
    // in the frontmatter (no Claude-binding keys), native $ARGUMENTS.
    const oc = await readFile(join(home, ".opencode/command/w/quick.md"), "utf8");
    expect(oc).toContain("description: Lightweight shortcut");
    expect(oc).not.toContain("allowed-tools");
    expect(oc).toContain("$ARGUMENTS");
    expect(oc).toContain("../../skills/w/loops/quick-loop/LOOP.md");
    expect(oc).toContain("../../skills/w/harness/HARNESS.md");
    expect(oc).toContain(`--root "${portablePath(join(home, ".opencode/skills/w"))}"`);
    expect(oc).not.toContain(CLAUDE_PLUGIN_BUNDLE_ROOT);

    // Crush: user:w:quick via ~/.crush/commands/w/quick.md — no frontmatter.
    // The wrapper opens with the host binding stamped at install and continues
    // into the authored body; what must NOT appear is a frontmatter delimiter,
    // since Crush parses none and would render it as text.
    const crush = await readFile(join(home, ".crush/commands/w/quick.md"), "utf8");
    expect(crush.startsWith("> **Structured-choice on this host (`crush`")).toBe(true);
    expect(crush).toContain("# quick — trampoline");
    expect(crush).not.toContain("---");
    expect(crush).toContain("$ARGUMENTS");
    expect(crush).toContain("../../../.config/crush/skills/w/loops/quick-loop/LOOP.md");
    expect(crush).toContain("../../../.config/crush/skills/w/harness/HARNESS.md");
    expect(crush).toContain(`--root "${portablePath(join(home, ".config/crush/skills/w"))}"`);
    expect(crush).not.toContain(CLAUDE_PLUGIN_BUNDLE_ROOT);
    // README.md is never installed as a command.
    expect(await fs.exists(join(home, ".crush/commands/w/README.md"))).toBe(false);
  });

  it("claude: preserves binding frontmatter and resolves links through ~/.claude/skills/w", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());

    const result = await selfInstallSkill(buildArgs({ from: source, target: "claude" }, []), ctx);

    expect(result.ok).toBe(true);
    // Claude-binding frontmatter stays intact; only bundle-relative links move
    // from their source location (skills/w/commands) to the installed bundle.
    const quick = await readFile(join(home, ".claude/commands/w/quick.md"), "utf8");
    expect(quick).toContain("allowed-tools:");
    expect(quick).toContain("../../skills/w/loops/quick-loop/LOOP.md");
    expect(quick).toContain("../../skills/w/harness/HARNESS.md");
    expect(quick).toContain(`--root "${portablePath(join(home, ".claude/skills/w"))}"`);
    expect(quick).not.toContain(CLAUDE_PLUGIN_BUNDLE_ROOT);
    expect(quick).not.toContain("`../loops/quick-loop/LOOP.md`");
    expect(quick).not.toContain("`../harness/HARNESS.md`");
    expect(await fs.exists(join(home, ".claude/commands/w/status.md"))).toBe(true);
    expect(await fs.exists(join(home, ".claude/commands/w/README.md"))).toBe(false);
  });

  it("crush: installs to ~/.config/crush/skills and migrates the dead ~/.crush/skills root (ownership-verified)", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    // ≤v19.1.0 leftovers in the root crush never reads: our bundle (carries the
    // fingerprint: SKILL.md `name: w` + harness manual) next to a FOREIGN skill.
    const legacyRoot = join(home, ".crush/skills");
    await mkdir(join(legacyRoot, "w", "harness"), { recursive: true });
    await writeFile(
      join(legacyRoot, "w", "SKILL.md"),
      "---\nname: w\ndescription: bundle\n---\n",
      "utf8",
    );
    await writeFile(join(legacyRoot, "w", "harness", "HARNESS.md"), "# harness\n", "utf8");
    await mkdir(join(legacyRoot, "someones-w-skill"), { recursive: true });
    await writeFile(
      join(legacyRoot, "someones-w-skill", "SKILL.md"),
      "---\nname: someones-w-skill\ndescription: foreign\n---\n",
      "utf8",
    );

    const result = await selfInstallSkill(buildArgs({ from: source, target: "crush" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(join(home, ".config/crush/skills", SKILL_DIR_NAME, "SKILL.md"))).toBe(
      true,
    );
    // Owned legacy bundle migrated away; the foreign dir has no fingerprint and survives.
    expect(await fs.exists(join(legacyRoot, "w"))).toBe(false);
    expect(await fs.exists(join(legacyRoot, "someones-w-skill", "SKILL.md"))).toBe(true);
  });

  it("gemini: installs to ~/.gemini/config/skills and migrates what it owns from ~/.gemini/skills", async () => {
    await seedCommandsFixture(source);
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    // agy 1.0.x read ~/.gemini/skills; 1.2.x reads only ~/.gemini/config/skills.
    const legacyRoot = join(home, ".gemini/skills");
    await mkdir(join(legacyRoot, "w", "harness"), { recursive: true });
    await writeFile(
      join(legacyRoot, "w", "SKILL.md"),
      "---\nname: w\ndescription: bundle\n---\n",
      "utf8",
    );
    await writeFile(join(legacyRoot, "w", "harness", "HARNESS.md"), "# harness\n", "utf8");
    for (const wrapper of ["w-quick", "w-status"]) {
      await mkdir(join(legacyRoot, wrapper), { recursive: true });
      await writeFile(
        join(legacyRoot, wrapper, "SKILL.md"),
        `---\nname: ${wrapper}\ndescription: old\n---\n\n> ${COMMAND_SKILL_MARKER}.\n`,
        "utf8",
      );
    }
    await mkdir(join(legacyRoot, "w-mine"), { recursive: true });
    await writeFile(
      join(legacyRoot, "w-mine", "SKILL.md"),
      "---\nname: w-mine\ndescription: foreign\n---\n",
      "utf8",
    );
    // A hand-made link into the legacy root, as a manual workaround leaves it.
    const liveRoot = join(home, ".gemini/config/skills");
    await mkdir(liveRoot, { recursive: true });
    await symlink(join(legacyRoot, "w-status"), join(liveRoot, "w-status"));

    const result = await selfInstallSkill(buildArgs({ from: source, target: "gemini" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(join(liveRoot, SKILL_DIR_NAME, "SKILL.md"))).toBe(true);
    for (const wrapper of ["w-quick", "w-status"]) {
      expect((await lstat(join(liveRoot, wrapper))).isDirectory()).toBe(true);
      expect(await fs.exists(join(liveRoot, wrapper, "SKILL.md"))).toBe(true);
      expect(await fs.exists(join(legacyRoot, wrapper))).toBe(false);
    }
    expect(await fs.exists(join(legacyRoot, "w"))).toBe(false);
    expect(await fs.exists(join(legacyRoot, "w-mine", "SKILL.md"))).toBe(true);
  });

  it("crush: migrates the pre-v19 bundle form (name: workflow + harness/SKILL.md) from the dead root", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    // v14.5–v18 shipped `name: workflow` and harness/SKILL.md — both renamed in v19.
    const legacyBundle = join(home, ".crush/skills/w");
    await mkdir(join(legacyBundle, "harness"), { recursive: true });
    await writeFile(
      join(legacyBundle, "SKILL.md"),
      "---\nname: workflow\ndescription: old bundle\n---\n",
      "utf8",
    );
    await writeFile(join(legacyBundle, "harness/SKILL.md"), "# old harness manual\n", "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "crush" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(legacyBundle)).toBe(false);
    expect(await fs.exists(join(home, ".crush/skills"))).toBe(false);
  });

  it("crush: a look-alike `w` without the bundle manual survives the install migration", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    const lookAlike = join(home, ".crush/skills/w");
    await mkdir(lookAlike, { recursive: true });
    await writeFile(
      join(lookAlike, "SKILL.md"),
      "---\nname: w\ndescription: user's own\n---\n",
      "utf8",
    );

    const result = await selfInstallSkill(buildArgs({ from: source, target: "crush" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(join(lookAlike, "SKILL.md"))).toBe(true);
  });

  it("crush: pre-rename names in the dead root are swept and the emptied root is reported", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    const legacyRoot = join(home, ".crush/skills");
    await mkdir(join(legacyRoot, "agent-workflow"), { recursive: true });
    await writeFile(join(legacyRoot, "agent-workflow/SKILL.md"), "# pre-rename\n", "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "crush" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(legacyRoot)).toBe(false);
    if (result.ok && result.data) {
      expect(result.data.dests[0]?.cleaned_legacy).toContain(legacyRoot);
    }
  });

  it("codex: drops the inert ~/.codex/commands parent when the legacy w/ cleanup leaves it empty", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    await mkdir(join(home, ".codex/commands/w"), { recursive: true });
    await writeFile(join(home, ".codex/commands/w/quick.md"), "# stale ≤v18 wrapper\n", "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "codex" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(join(home, ".codex/commands"))).toBe(false);
  });

  it("codex: keeps ~/.codex/commands when the user has own content next to the legacy w/", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    await mkdir(join(home, ".codex/commands/w"), { recursive: true });
    await writeFile(join(home, ".codex/commands/w/quick.md"), "# stale ≤v18 wrapper\n", "utf8");
    await writeFile(join(home, ".codex/commands/keep.md"), "# user file\n", "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "codex" }, []), ctx);

    expect(result.ok).toBe(true);
    expect(await fs.exists(join(home, ".codex/commands/w"))).toBe(false);
    expect(await fs.exists(join(home, ".codex/commands/keep.md"))).toBe(true);
  });

  it("--target=invalid is rejected with INVALID_TARGET", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(buildArgs({ from: source, target: "vscode" }, []), ctx);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_TARGET");
    }
  });

  it("rejects when destination exists without --force (any target with conflict)", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const claudeDest = join(home, ".claude/skills", SKILL_DIR_NAME);
    await mkdir(claudeDest, { recursive: true });
    await writeFile(join(claudeDest, "SKILL.md"), "old\n", "utf8");

    const result = await selfInstallSkill(
      buildArgs({ from: source, target: "all" }, ["--confirm-all"]),
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("DEST_EXISTS");
      expect(result.error.message).toContain("--force");
    }

    // Old content preserved; codex not created either.
    const old = await readFile(join(claudeDest, "SKILL.md"), "utf8");
    expect(old).toBe("old\n");
    expect(await fs.exists(join(home, ".codex/skills", SKILL_DIR_NAME))).toBe(false);
  });

  it("overwrites existing dest with --force; reports overwrote_existing per target", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const claudeDest = join(home, ".claude/skills", SKILL_DIR_NAME);
    await mkdir(claudeDest, { recursive: true });
    await writeFile(join(claudeDest, "SKILL.md"), "old\n", "utf8");

    const result = await selfInstallSkill(
      buildArgs({ from: source, target: "all" }, ["--confirm-all", "--force"]),
      ctx,
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.data) {
      const claude = result.data.dests.find((d) => d.target === "claude");
      const codex = result.data.dests.find((d) => d.target === "codex");
      expect(claude?.overwrote_existing).toBe(true);
      expect(codex?.overwrote_existing).toBe(false);
    }

    const fresh = await readFile(join(claudeDest, "SKILL.md"), "utf8");
    expect(fresh).toContain("name: agent-workflow");
  });

  it("--dry-run does not write anything; dests reports preview per target", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(
      buildArgs({ from: source, target: "all" }, ["--dry-run"]),
      ctx,
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.data) {
      expect(result.data.status).toBe("dry-run");
      expect(result.data.dests).toHaveLength(HOST_INSTALL_TARGETS.length);
      expect(result.data.dests.every((d) => d.status === "dry-run")).toBe(true);
      expect("mcp_server" in result.data).toBe(false);
    }

    expect(await fs.exists(join(home, ".claude/skills", SKILL_DIR_NAME))).toBe(false);
    expect(await fs.exists(join(home, ".codex/skills", SKILL_DIR_NAME))).toBe(false);
    expect(await fs.exists(join(home, ".codex", "config.toml"))).toBe(false);
  });

  it("instala la skill sin tocar una entrada MCP homónima ajena", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    await mkdir(join(home, ".codex"), { recursive: true });
    const foreign = '[mcp_servers.agent-workflow]\ncommand = "node"\nargs = ["foreign.js"]\n';
    await writeFile(join(home, ".codex", "config.toml"), foreign, "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "codex" }, []), ctx);

    expect(result.ok).toBe(true);
    if (result.ok && result.data) expect("mcp_server" in result.data).toBe(false);
    expect(await fs.exists(join(home, ".codex", "skills", SKILL_DIR_NAME))).toBe(true);
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toBe(foreign);
  });

  it("rejects local source missing SKILL.md", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const badSource = join(workdir, "bad");
    await mkdir(badSource, { recursive: true });

    const result = await selfInstallSkill(
      buildArgs({ from: badSource, target: "all" }, ["--confirm-all"]),
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SKILL_REPO");
    }
  });

  it("rejects local source with invalid SKILL.md frontmatter", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const invalidSource = join(workdir, "invalid");
    await makeFakeRepo(invalidSource, false);

    const result = await selfInstallSkill(
      buildArgs({ from: invalidSource, target: "all" }, ["--confirm-all"]),
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SKILL_FRONTMATTER");
    }
  });

  it("rejects nonexistent local path", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(
      buildArgs({ from: join(workdir, "does-not-exist"), target: "all" }, ["--confirm-all"]),
      ctx,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("SOURCE_NOT_FOUND");
    }
  });

  it("rejects --from <https URL> with INVALID_SOURCE (bundled-only since v3.0.2)", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(
      buildArgs({ from: "https://github.com/Tacuchi/agent-workflow-manager.git", target: "all" }, [
        "--confirm-all",
      ]),
      ctx,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SOURCE");
      expect(result.error.message).toContain("bundled");
    }
    expect(proc.calls).toHaveLength(0);
  });

  it("rejects --from git@... ssh URL with INVALID_SOURCE", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(
      buildArgs({ from: "git@github.com:Tacuchi/agent-workflow-cli.git", target: "all" }, [
        "--confirm-all",
      ]),
      ctx,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SOURCE");
    }
  });

  it("uses bundled skill when --from is not provided", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(
      buildArgs({ target: "all" }, ["--confirm-all"]),
      ctx,
      async () => source,
    );

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    if (result.ok && result.data) {
      expect(result.data.source_kind).toBe("bundled");
      expect(result.data.source).toBe(source);
      expect(result.data.status).toBe("installed");
    }

    const installed = await readFile(
      join(home, ".claude/skills", SKILL_DIR_NAME, "SKILL.md"),
      "utf8",
    );
    expect(installed).toContain("name: agent-workflow");

    expect(proc.calls).toHaveLength(0);
  });

  it("returns BUNDLED_NOT_FOUND when bundled is missing and --from omitted", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);

    const result = await selfInstallSkill(
      buildArgs({ target: "all" }, ["--confirm-all"]),
      ctx,
      async () => null,
    );

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    if (!result.ok) {
      expect(result.error.code).toBe("BUNDLED_NOT_FOUND");
      expect(result.error.message).toContain("--from");
      expect(result.error.message).not.toContain("http");
    }
    expect(proc.calls).toHaveLength(0);
  });

  it("SKILL_DIR_NAME points to the bundled skill name", () => {
    expect(SKILL_DIR_NAME).toBe("w");
  });

  it("install removes legacy agent-workflow skill + commands dirs (cleaned_legacy)", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    // Seed a pre-`w`-rename install on claude.
    const legacySkill = join(home, ".claude/skills/agent-workflow");
    const legacyCmds = join(home, ".claude/commands/agent-workflow");
    await mkdir(legacySkill, { recursive: true });
    await writeFile(join(legacySkill, "SKILL.md"), "---\nname: agent-workflow\n---\n", "utf8");
    await mkdir(legacyCmds, { recursive: true });
    await writeFile(join(legacyCmds, "session.md"), "# session\n", "utf8");

    const result = await selfInstallSkill(buildArgs({ from: source, target: "claude" }, []), ctx);

    expect(result.ok).toBe(true);
    // Legacy artifacts gone, new install present.
    expect(await fs.exists(legacySkill)).toBe(false);
    expect(await fs.exists(legacyCmds)).toBe(false);
    expect(await fs.exists(join(home, ".claude/skills", SKILL_DIR_NAME))).toBe(true);
    if (result.ok && result.data) {
      const claude = result.data.dests.find((d) => d.target === "claude");
      expect(claude?.cleaned_legacy).toEqual(expect.arrayContaining([legacySkill, legacyCmds]));
    }
  });

  it("--keep-legacy preserves the old agent-workflow dirs", async () => {
    const fs = new RealFs();
    const ctx = buildCtx(home, fs, new FakeProcess());
    const legacySkill = join(home, ".claude/skills/agent-workflow");
    await mkdir(legacySkill, { recursive: true });
    await writeFile(join(legacySkill, "SKILL.md"), "---\nname: agent-workflow\n---\n", "utf8");

    const result = await selfInstallSkill(
      buildArgs({ from: source, target: "claude" }, ["--keep-legacy"]),
      ctx,
    );

    expect(result.ok).toBe(true);
    expect(await fs.exists(legacySkill)).toBe(true); // preserved
    if (result.ok && result.data) {
      const claude = result.data.dests.find((d) => d.target === "claude");
      expect(claude?.cleaned_legacy).toBeUndefined();
    }
  });

  it("--target missing → TARGET_REQUIRED", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const result = await selfInstallSkill(buildArgs({ from: source }, []), ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TARGET_REQUIRED");
      expect(result.error.message).toContain("--target");
    }
  });

  it("--target all without --confirm-all → CONFIRM_ALL_REQUIRED", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const result = await selfInstallSkill(buildArgs({ from: source, target: "all" }, []), ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("CONFIRM_ALL_REQUIRED");
      expect(result.error.message).toContain("--confirm-all");
    }
  });

  it("--target all with --dry-run does NOT require --confirm-all", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const result = await selfInstallSkill(
      buildArgs({ from: source, target: "all" }, ["--dry-run"]),
      ctx,
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.data) {
      expect(result.data.status).toBe("dry-run");
    }
  });

  it("instalar el bundle deja intactos una skill, su registro y el cache ajeno", async () => {
    const fs = new RealFs();
    const proc = new FakeProcess();
    const ctx = buildCtx(home, fs, proc);
    const foreign = join(home, ".claude", "skills", "ajena", "SKILL.md");
    const registry = join(home, ".agents", ".skills-registry.json");
    const cached = join(
      home,
      ".claude",
      "plugins",
      "cache",
      "user-market",
      "ajena",
      "1.0",
      "SKILL.md",
    );
    await mkdir(join(home, ".claude", "skills", "ajena"), { recursive: true });
    await mkdir(join(home, ".agents"), { recursive: true });
    await mkdir(join(home, ".claude", "plugins", "cache", "user-market", "ajena", "1.0"), {
      recursive: true,
    });
    await writeFile(foreign, "skill anterior intacta\n");
    await writeFile(registry, '{"skills":{"ajena":{}}}\n');
    await writeFile(cached, "cache anterior intacto\n");
    const result = await selfInstallSkill(buildArgs({ from: source, target: "claude" }, []), ctx);
    expect(result.ok).toBe(true);
    expect(await readFile(foreign, "utf8")).toBe("skill anterior intacta\n");
    expect(await readFile(registry, "utf8")).toBe('{"skills":{"ajena":{}}}\n');
    expect(await readFile(cached, "utf8")).toBe("cache anterior intacto\n");
  });
});

describe("selfInstallSkill · /w:hub-compact reaches every host in temporary installs", () => {
  it.each([...HOST_INSTALL_TARGETS])(
    "%s receives the approval and recovery procedure",
    async (target) => {
      const root = await mkdtemp(join(tmpdir(), "aw-hub-compact-install-"));
      try {
        const source = join(root, "source");
        const home = join(root, "home");
        await mkdir(home);
        await makeFakeRepo(source);
        await seedCommandsFixture(source);
        await writeFile(
          join(source, "commands/hub-compact.md"),
          await readFile(join(__dirname, "../../skills/w/commands/hub-compact.md")),
        );
        const result = await selfInstallSkill(
          buildArgs({ from: source, target }, []),
          buildCtx(home, new RealFs(), new FakeProcess()),
        );
        expect(result.ok, target).toBe(true);
        const find = async (path: string): Promise<string[]> => {
          const files: string[] = [];
          for (const entry of await readdir(path, { withFileTypes: true })) {
            const child = join(path, entry.name);
            if (entry.isDirectory()) files.push(...(await find(child)));
            else if (/(hub-compact\.(md|toml)|w-hub-compact\/SKILL\.md)$/.test(portablePath(child)))
              files.push(child);
          }
          return files;
        };
        const surfaces = (await find(home)).filter(
          (path) => !portablePath(path).includes("/w/commands/"),
        );
        expect(surfaces.length, target).toBeGreaterThan(0);
        for (const path of surfaces) {
          const body = await readFile(path, "utf8");
          expect(body).toContain("aw hub compact prepare --input-json -");
          expect(body).toContain("--approval");
          expect(body).toContain("aw hub compact restore");
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe("selfInstallSkill · /w:recall reaches every host bound to it (plan 062)", () => {
  let workdir: string;

  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), "aw-recall-install-"));
  });

  afterEach(async () => {
    await rm(workdir, { recursive: true, force: true });
  });

  /** Every installed command surface for `recall`, leaving out the canonical bundle copy. */
  async function recallSurfaces(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await recallSurfaces(full)));
      else if (/(^|\/)(recall\.(md|toml)|w-recall\/SKILL\.md)$/.test(portablePath(full)))
        out.push(full);
    }
    return out.filter((path) => !portablePath(path).includes(`/${SKILL_DIR_NAME}/commands/`));
  }

  it.each([...HOST_INSTALL_TARGETS])(
    "%s recibe recall con host explícito sólo en su carpeta exclusiva",
    async (target) => {
      const source = join(workdir, "source");
      const home = join(workdir, `home-${target}`);
      await mkdir(home, { recursive: true });
      await makeFakeRepo(source);
      await seedCommandsFixture(source);
      await writeFile(
        join(source, "commands/recall.md"),
        "---\ndescription: Recall.\n---\n\n# recall\n\n1. `aw host-memory --json` reads the other hosts.\n",
        "utf8",
      );

      const result = await selfInstallSkill(
        buildArgs({ from: source, target }, []),
        buildCtx(home, new RealFs(), new FakeProcess()),
      );
      expect(result.ok, target).toBe(true);

      const host = harnessByInstallTarget(target)?.id;
      const surfaces = await recallSurfaces(home);
      expect(surfaces.length, target).toBeGreaterThan(0);
      for (const surface of surfaces) {
        if (target === "oz") {
          const content = await readFile(surface, "utf8");
          expect(content, surface).toContain("aw host-memory --json");
          expect(content, surface).not.toContain("--host");
          continue;
        }
        expect(await readFile(surface, "utf8"), surface).toContain(
          `aw host-memory --host ${host} --json`,
        );
      }
    },
  );
});
