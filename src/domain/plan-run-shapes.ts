/**
 * Shapes the plan documents, the board and the decision notes share: how far a
 * plan's verification went, the final validation each source declares, a batch
 * range and an exact test failure. Plain data with their guards; nothing here
 * reads or writes.
 */

import type { EffectClass } from "./capability/effects.js";

export const ASSURANCE_STATUSES = [
  "verified",
  "partially_verified",
  "unverified_accepted",
] as const;

/** How much of a plan's declared verification actually ran. */
export type AssuranceStatus = (typeof ASSURANCE_STATUSES)[number];

export function isAssuranceStatus(value: unknown): value is AssuranceStatus {
  return typeof value === "string" && (ASSURANCE_STATUSES as readonly string[]).includes(value);
}

export interface FinalValidationCommand {
  command: string | null;
  origin: "plan" | "source" | null;
  action?: string;
}

/** The build and test a source runs before a plan closes. */
export interface FinalValidationSource {
  alias: string;
  build: FinalValidationCommand;
  test: FinalValidationCommand;
}

/** One execution batch of a plan: its id, its mode and the phases it covers. */
export interface PlanExecBatchRange {
  id: string;
  mode: "continuous" | "isolated";
  phases: number[];
}

/** Exact runner-reported file (or JVM class) and full case name; no wildcard exemptions. */
export interface TestFailure {
  file: string;
  case: string;
}

export function isTestFailure(value: unknown): value is TestFailure {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return [entry.file, entry.case].every(
    (part) => typeof part === "string" && part.trim().length > 0,
  );
}

/**
 * One approval, scoped to what it was given over: `digest` names the exact
 * bytes, `destinations` the paths it seals (empty when it seals none) and
 * `classes` the effects it covers.
 */
export interface EffectGrant {
  digest: string;
  destinations: string[];
  classes: EffectClass[];
}
