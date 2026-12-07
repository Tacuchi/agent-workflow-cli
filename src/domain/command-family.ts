/**
 * The family of a `/w:` flow command, and whether the next action leaves the
 * family the document was in.
 *
 * A change of family is where a clean pane pays off: the next flow starts from
 * its own document, not from the context the previous one built up. It is
 * deduced from the document's state alone, so a fresh session asking
 * `aw resume` gets the same answer as the one that just closed the flow.
 */
export type CommandFamily = "spec" | "plan" | "exec" | "quick";

const FAMILIES: Record<string, CommandFamily> = {
  "spec-new": "spec",
  "spec-refine": "spec",
  "plan-new": "plan",
  "plan-refine": "plan",
  "plan-exec": "exec",
  quick: "quick",
};

/** The family of `/w:<flow> …`, or null for anything that is not a flow command. */
export function commandFamily(command: string): CommandFamily | null {
  const match = /^\/w:([a-z-]+)(?:\s|$)/.exec(command.trim());
  return match?.[1] !== undefined ? (FAMILIES[match[1]] ?? null) : null;
}

/** What the family decision reads from a proposed action and its document. */
export interface FamilyChangeInput {
  /** The proposed command; null when the action is blocked. */
  command: string | null;
  /** The action is a handoff out of a plan (to plan-refine, spec-refine or spec-new). */
  handoff: boolean;
  /** The document is a plan whose execution already started. */
  planStarted: boolean;
}

/**
 * True when the proposed command opens a family the document was not in:
 *
 * - spec in draft → `spec-refine`: same family;
 * - spec `ready-for-plan` → `plan-new`: change;
 * - plan not started → `plan-exec`: change; plan running → `plan-exec`: same;
 * - handoff out of a plan → change;
 * - plan in draft → `plan-refine`: same family.
 *
 * A blocked action has no command and never changes family.
 */
export function changesFamily(input: FamilyChangeInput): boolean {
  if (input.command === null) return false;
  const family = commandFamily(input.command);
  if (family === null) return false;
  if (input.handoff) return true;
  switch (family) {
    case "plan":
      return /^\/w:plan-new(?:\s|$)/.test(input.command.trim());
    case "exec":
      return !input.planStarted;
    default:
      return false;
  }
}
