/**
 * Gate enforcement decisions (plan row 3.1).
 *
 * Mirrors upstream hooks/gate-enforce.py: FAIL blocks; a pending gate blocks
 * verdict-less resumes unless the call carries a generated resolution verb;
 * structured {overall} verdicts are parsed like strings.
 */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ChainState } from "../../src/lib/types.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifact = join("hooks", "lib", "_generated", "resolution-verbs.json");
const bundled = join("node_modules", "claude-prompts", artifact);
const missing = new Set<string>();

// Only the missing-artifact case hides files. All reads use the real filesystem.
jest.unstable_mockModule("node:fs", () => ({
  ...fs,
  existsSync: (path: fs.PathLike) => !missing.has(String(path)) && fs.existsSync(path),
}));
const {
  evaluateGateBlock,
  loadResolutionVerbs,
  resetVerbCache,
} = await import("../../src/lib/gate-enforcement.js");

const PENDING: ChainState = {
  chain_id: "chain-x#1",
  current_step: 2,
  total_steps: 4,
  pending_gate: "code-quality",
  gate_criteria: [],
  last_prompt_id: "implement",
  pending_shell_verify: null,
  shell_verify_attempts: 0,
};

describe("evaluateGateBlock", () => {
  const originalWorkspace = process.env.MCP_WORKSPACE;

  beforeEach(() => {
    delete process.env.MCP_WORKSPACE;
    resetVerbCache();
  });

  afterEach(() => {
    missing.clear();
    resetVerbCache();
    if (originalWorkspace === undefined) delete process.env.MCP_WORKSPACE;
    else process.env.MCP_WORKSPACE = originalWorkspace;
  });

  it("passes when no gate is pending", () => {
    expect(evaluateGateBlock({ state: null })).toBeNull();
    expect(
      evaluateGateBlock({ state: { ...PENDING, pending_gate: null } })
    ).toBeNull();
  });

  it("blocks string FAIL verdicts", () => {
    const denial = evaluateGateBlock({
      state: PENDING,
      inputArgs: { gate_verdict: "GATE_REVIEW: FAIL - broken" },
    });
    expect(denial).toContain("Gate FAIL");
  });

  it("allows string PASS verdicts", () => {
    expect(
      evaluateGateBlock({
        state: PENDING,
        inputArgs: { gate_verdict: "GATE_REVIEW: PASS - ok" },
      })
    ).toBeNull();
  });

  it("blocks structured {overall: FAIL} verdicts", () => {
    const denial = evaluateGateBlock({
      state: PENDING,
      outputArgs: { gate_verdict: { overall: "FAIL", rationale: "bad" } },
    });
    expect(denial).toContain("structured");
  });

  it("allows structured {overall: PASS} verdicts", () => {
    expect(
      evaluateGateBlock({
        state: PENDING,
        outputArgs: { gate_verdict: { overall: "PASS", rationale: "ok" } },
      })
    ).toBeNull();
  });

  it("blocks verdict-less chain resumes with no resolution verb", () => {
    const denial = evaluateGateBlock({
      state: PENDING,
      inputArgs: { chain_id: "chain-x#1" },
    });
    expect(denial).toContain("requires a response");
  });

  it("accepts a gate_action-carrying resume when verbs are loaded", () => {
    // Simulate the generated contract by pointing MCP_WORKSPACE at a temp fixture.
    const dir = fs.mkdtempSync(join(tmpdir(), "verbs-"));
    try {
      fs.mkdirSync(dirname(join(dir, artifact)), { recursive: true });
      fs.writeFileSync(join(dir, artifact), JSON.stringify(["cancel", "gate_action", "gate_verdict"]));
      process.env.MCP_WORKSPACE = dir;
      expect(loadResolutionVerbs()).toEqual(["cancel", "gate_action", "gate_verdict"]);
      expect(
        evaluateGateBlock({
          state: PENDING,
          inputArgs: { chain_id: "chain-x#1", gate_action: "retry" },
        })
      ).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts a retry using the verbs shipped by claude-prompts without a workspace", () => {
    const verbs = JSON.parse(fs.readFileSync(join(root, bundled), "utf8"));
    expect(verbs).toEqual(["cancel", "gate_action", "gate_verdict"]);
    expect(loadResolutionVerbs()).toEqual(verbs);
    expect(
      evaluateGateBlock({
        state: PENDING,
        inputArgs: { chain_id: "chain-x#1", gate_action: "retry" },
      })
    ).toBeNull();
  });

  it("degrades to blocking when no verbs artifact resolves (fail-open)", () => {
    missing.add(join(root, bundled));
    missing.add(resolve(root, "..", bundled));
    missing.add(join("/nonexistent-project-dir", bundled));
    expect(loadResolutionVerbs("/nonexistent-project-dir")).toEqual([]);
    const denial = evaluateGateBlock({
      state: PENDING,
      inputArgs: { chain_id: "chain-x#1" },
    });
    expect(denial).toContain("requires a response");
    expect(
      evaluateGateBlock({
        state: PENDING,
        inputArgs: { chain_id: "chain-x#1", gate_action: "retry" },
      })
    ).toContain("requires a response");
  });
});
