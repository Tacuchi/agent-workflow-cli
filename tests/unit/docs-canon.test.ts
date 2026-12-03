import { describe, expect, it } from "vitest";
import { nodeFromDocPath } from "../../src/domain/agent-workflow-node.js";

describe("DocsCanon", () => {
  it("lets domain readers receive their roots instead of rebuilding docs/specs|plans", () => {
    const canon = {
      research: "knowledge/research",
      spec: "knowledge/specs",
      plan: "knowledge/plans",
    };

    expect(nodeFromDocPath("knowledge/specs/1000-spec-corte.md", canon)).toEqual({
      kind: "spec",
      key: "1000",
    });
    expect(nodeFromDocPath("docs/specs/1000-spec-corte.md", canon)).toBeNull();
  });
});
