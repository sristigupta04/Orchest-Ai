import type { LogLevel } from './status.js';
import { redactSecrets, redactValue } from './redact.js';

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerOptions {
  level?: LogLevel;
  /** Sink for finished lines. Defaults to stdout (JSON lines). */
  write?: (line: string) => void;
}

/** Small structured logger that never prints secrets. */
export function createLogger(service: string, options: LoggerOptions = {}): Logger {
  const minLevel = LEVEL_WEIGHT[options.level ?? (process.env.LOG_LEVEL as LogLevel) ?? 'info'] ?? 20;
  const sink = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const base = { service };

  function emit(level: LogLevel, message: string, meta?: Record<string, unknown>, bindings: Record<string, unknown> = {}) {
    if (LEVEL_WEIGHT[level] < minLevel) return;
    const entry: Record<string, unknown> = {
      level,
      time: new Date().toISOString(),
      ...base,
      ...bindings,
      ...(meta ? (redactValue(meta) as Record<string, unknown>) : {}),
      msg: redactSecrets(message),
    };
    try {
      sink(JSON.stringify(entry));
    } catch {
      sink(`{"level":"error","service":"logger","msg":"Failed to serialize log entry"}`);
    }
  }

  const logger: Logger = {
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
    child: (childBindings) => makeChild(childBindings),
  };

  function makeChild(bindings: Record<string, unknown>): Logger {
    return {
      debug: (message, meta) => emit('debug', message, meta, bindings),
      info: (message, meta) => emit('info', message, meta, bindings),
      warn: (message, meta) => emit('warn', message, meta, bindings),
      error: (message, meta) => emit('error', message, meta, bindings),
      child: (extra) => makeChild({ ...bindings, ...extra }),
    };
  }

  return logger;
}

/** Error helpers: produce a safe message for API responses. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
