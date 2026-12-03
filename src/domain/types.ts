export type SessionState = "active" | "closed" | "paused" | "abandoned";

export type ExitCode = 0 | 1 | 2;

export interface CliError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** A shape problem the command noticed and went on: never changes the exit code. */
export interface CliWarning {
  code: string;
  message: string;
  /** One concrete next action, when there is one. */
  action?: string;
}

export interface CommandResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: CliError;
  /** Warnings travel next to data or error, in JSON and in human output alike. */
  warnings?: CliWarning[];
  exitCode: ExitCode;
  /** A stdio protocol command reserves stdout for protocol frames only. */
  suppressOutput?: boolean;
}
