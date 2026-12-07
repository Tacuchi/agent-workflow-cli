// Spec 074 (AC-02, AC-03): inside an orchestrator, `aw resume` recommends a
// clean pane when the next route changes family, with the `master` invocation
// appended. `command` never changes and `aw status` never sees it.

import { describe, expect, it } from "vitest";
import { PathsService } from "../../src/application/paths-service.js";
import { type ResumeProposal, runResume } from "../../src/application/resume-service.js";
import { runStatusCommand } from "../../src/application/status-service.js";
import { normalizeNamespace } from "../../src/runtime/namespace.js";
import { FakeEnv } from "../helpers/fake-env.js";
import { MemFs } from "../helpers/mem-fs.js";

const NOW = new Date(2026, 11, 6, 12, 0, 0);
const SPEC = "docs/specs/001-spec-cupon.md";
const PLAN = "docs/plans/002-plan-cupon.md";

const NONE = new FakeEnv("/home", "/cwd", { CLAUDECODE: "1" });
const HERDR = new FakeEnv("/home", "/cwd", { CLAUDECODE: "1", HC_TERMINAL_ID: "t1" });
const HERDR_CODEX = new FakeEnv("/home", "/cwd", { CODEX_HOME: "/c", HC_TERMINAL_ID: "t1" });

function paths(): PathsService {
  return new PathsService(normalizeNamespace("workflow"), "/home", "/cwd");
}

function hub(files: Record<string, string>): MemFs {
  const fs = new MemFs();
  fs.file("/cwd/.workflow/agent-workflow.json", '{"agent_workflow":1}\n');
  for (const [rel, text] of Object.entries(files)) fs.file(`/cwd/${rel}`, text);
  return fs;
}

const spec = (status: string) => `---\nstatus: ${status}\n---\n\n# Spec 001 — cupon\n`;

function plan(state: string, tasks: string, baseline?: string): string {
  return [
    "# Plan 002 — cupon",
    "",
    `> Derived from ${SPEC}`,
    ...(baseline === undefined ? [] : [`> Baseline: ${SPEC}@sha256:${baseline}`]),
    `> Estado: ${state}`,
    "",
    "## Tasks",
    "",
    "### F1 — el cupón vence",
    "> Estado: pendiente",
    "",
    tasks,
    "",
  ].join("\n");
}

async function proposalFor(fs: MemFs, env: FakeEnv, target: string): Promise<ResumeProposal> {
  const out = await runResume(fs, env, paths(), { target, now: NOW });
  if (out.status !== "proposal") throw new Error(`expected a proposal, got ${out.status}`);
  return out.proposal;
}

describe("aw resume — fresh_pane when the route changes family", () => {
  it("spec ready-for-plan inside an orchestrator: /w:plan-new <spec> /master", async () => {
    const fs = hub({ [SPEC]: spec("ready-for-plan") });
    const proposal = await proposalFor(fs, HERDR, SPEC);
    expect(proposal.action.fresh_pane).toEqual({
      orchestrator: "herdr-core",
      command: `/w:plan-new ${SPEC} /master`,
    });
  });

  it("the same case on Codex appends $master", async () => {
    const fs = hub({ [SPEC]: spec("ready-for-plan") });
    const proposal = await proposalFor(fs, HERDR_CODEX, SPEC);
    expect(proposal.action.fresh_pane?.command).toBe(`/w:plan-new ${SPEC} $master`);
  });

  it("a draft spec stays in its family: no pane", async () => {
    const fs = hub({ [SPEC]: spec("draft") });
    const proposal = await proposalFor(fs, HERDR, SPEC);
    expect(proposal.command).toBe(`/w:spec-refine ${SPEC}`);
    expect(proposal.action.fresh_pane).toBeUndefined();
  });

  it("an untouched plan gets a pane; a running one does not", async () => {
    const fresh = hub({ [SPEC]: spec("ready-for-plan"), [PLAN]: plan("ready", "- [ ] T1.1") });
    expect((await proposalFor(fresh, HERDR, PLAN)).action.fresh_pane?.command).toBe(
      `/w:plan-exec ${PLAN} /master`,
    );

    const running = hub({
      [SPEC]: spec("ready-for-plan"),
      [PLAN]: plan("in-progress", "- [x] T1.1\n- [ ] T1.2"),
    });
    const proposal = await proposalFor(running, HERDR, PLAN);
    expect(proposal.command).toBe(`/w:plan-exec ${PLAN}`);
    expect(proposal.action.fresh_pane).toBeUndefined();
  });

  it("a handoff to plan-refine gets a pane", async () => {
    const fs = hub({
      [SPEC]: spec("ready-for-plan"),
      [PLAN]: plan("ready", "- [ ] T1.1", "0".repeat(64)),
    });
    const proposal = await proposalFor(fs, HERDR, PLAN);
    expect(proposal.action.kind).toBe("handoff");
    expect(proposal.action.fresh_pane?.command).toBe(`/w:plan-refine ${PLAN} /master`);
  });

  it("without an orchestrator there is never a pane, and command is identical", async () => {
    const files = { [SPEC]: spec("ready-for-plan"), [PLAN]: plan("ready", "- [ ] T1.1") };
    for (const target of [SPEC, PLAN]) {
      const plain = await proposalFor(hub(files), NONE, target);
      const inside = await proposalFor(hub(files), HERDR, target);
      expect(plain.action.fresh_pane).toBeUndefined();
      expect(inside.action.fresh_pane).toBeDefined();
      expect(inside.command).toBe(plain.command);
      expect(inside.action.command).toBe(plain.action.command);
    }
  });

  it("the pipeline candidates carry it too", async () => {
    const fs = hub({ [SPEC]: spec("ready-for-plan") });
    const out = await runResume(fs, HERDR, paths(), { now: NOW });
    expect(out.status).toBe("proposal");
    if (out.status !== "proposal") return;
    expect(out.proposal.action.fresh_pane?.command).toBe(`/w:plan-new ${SPEC} /master`);
    expect(out.candidates?.[0]?.action.fresh_pane?.command).toBe(`/w:plan-new ${SPEC} /master`);
  });

  it("the JSON of aw status does not change", async () => {
    const files = { [SPEC]: spec("ready-for-plan"), [PLAN]: plan("ready", "- [ ] T1.1") };
    const plain = await runStatusCommand(hub(files), NONE, paths(), { now: NOW });
    const inside = await runStatusCommand(hub(files), HERDR, paths(), { now: NOW });
    expect(JSON.stringify(inside)).toBe(JSON.stringify(plain));
    expect(JSON.stringify(inside)).not.toContain("fresh_pane");
  });
});
