import type { EnvPort } from "../ports/env.js";
import type { FileSystemPort } from "../ports/file-system.js";
import type { GitPort } from "../ports/git.js";
import {
  type AgentWorkflowIndex,
  type IndexedDiscarded,
  type IndexedHub,
  type IndexedPlan,
  type IndexedSpec,
  type OrphanUnit,
  type PendingRetirement,
  type PipelineItem,
  type UnreadableSource,
  buildAgentWorkflowIndex,
} from "./agent-workflow-index-service.js";
import type { PathsService } from "./paths-service.js";
import type { UnsortedDocs } from "./unsorted-docs-service.js";

/**
 * `status` projected out of the agent-workflow index.
 *
 * The reading itself lives in `agent-workflow-index-service` — this module only
 * shapes it for one command, so `status` and `resume` can never answer the
 * same question differently. Everything here is derivation; nothing re-reads
 * the filesystem and nothing writes to it.
 */

export type { PipelineItem } from "./agent-workflow-index-service.js";

export interface StatusOutput {
  hub: IndexedHub;
  last_activity: string | null;
  specs: IndexedSpec[];
  plans: IndexedPlan[];
  /**
   * Always empty: kept so the payload keeps its shape. The documents model has no
   * sessions, no session history and no retirement ledger to report.
   */
  sessions: { active: never[]; closed: never[]; paused: never[]; abandoned: never[] };
  history_remote_rows: never[];
  history_collisions: never[];
  discarded: IndexedDiscarded[];
  terminal_events: never[];
  /**
   * Retirements in flight. While one is here, nothing on this board is a settled
   * reading — and finishing it is a mutation, so what a read owes is the fact.
   */
  pending_retirements: PendingRetirement[];
  /** Always empty: no number is held outside its document. */
  reservations: never[];
  /** what is left to do, in priority order — the same list `resume` routes from */
  pipeline: PipelineItem[];
  /**
   * Active sessions holding work with no document of their own, by folder.
   *
   * A notice, never a row of pending work: the session mechanics belong to the
   * central agent-workflow, and asking a person to weigh a loose checkpoint against an
   * open plan asked them to do the runtime's bookkeeping.
   */
  loose_sessions: string[];
  /** Units that outlived their session: pending cleanup, never cleaned on their own. */
  orphan_units: OrphanUnit[];
  unreadable_sources?: UnreadableSource[];
  isolation_error?: string;
  /** Invalid `[docs]` config: no documentary path was guessed. */
  docs_table_ignored?: string[];
  /** Documents out of order, only when there is at least one. */
  unsorted_docs?: UnsortedDocs;
  counts: {
    specs: number;
    specs_refined: number;
    plans: number;
    sessions_active: number;
    sessions_closed: number;
    sessions_paused: number;
    sessions_abandoned: number;
    discarded: number;
    /** How many retirements the ledger records. */
    terminal_events: number;
    pending: number;
  };
}

export interface StatusInput {
  now?: Date;
  /** Read isolation units too; without it the output is the pre-units one. */
  git?: GitPort;
}

/**
 * Read-only whole-hub status aggregator. Never throws on a reachable cwd:
 * an uninitialized hub returns `initialized:false` with empty collections;
 * a single unreadable file is skipped rather than tanking the command.
 */
export async function runStatusCommand(
  fs: FileSystemPort,
  env: EnvPort,
  paths: PathsService,
  input: StatusInput = {},
): Promise<StatusOutput> {
  return statusOfIndex(await buildAgentWorkflowIndex(fs, env, paths, input));
}

/** The board over an index already built, so a caller that also routes `resume` builds it once. */
export function statusOfIndex(index: AgentWorkflowIndex): StatusOutput {
  return {
    hub: index.hub,
    last_activity: index.last_activity,
    specs: index.specs,
    plans: index.plans,
    sessions: { active: [], closed: [], paused: [], abandoned: [] },
    history_remote_rows: [],
    history_collisions: [],
    discarded: index.discarded,
    terminal_events: [],
    pending_retirements: index.pending_retirements,
    reservations: index.reservations,
    pipeline: index.pipeline,
    loose_sessions: index.loose_sessions,
    orphan_units: index.orphan_units,
    ...(index.unreadable_sources !== undefined
      ? { unreadable_sources: index.unreadable_sources }
      : {}),
    ...(index.isolation_error !== undefined ? { isolation_error: index.isolation_error } : {}),
    ...(index.docs_table_ignored !== undefined
      ? { docs_table_ignored: index.docs_table_ignored }
      : {}),
    ...(index.unsorted_docs !== undefined ? { unsorted_docs: index.unsorted_docs } : {}),
    counts: {
      specs: index.specs.length,
      specs_refined: index.specs.filter((s) => s.status === "ready-for-plan").length,
      plans: index.plans.length,
      sessions_active: 0,
      sessions_closed: 0,
      sessions_paused: 0,
      sessions_abandoned: 0,
      discarded: index.discarded.length,
      terminal_events: 0,
      pending: index.pipeline.length,
    },
  };
}
