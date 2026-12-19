import * as Sentry from "@sentry/node";
import type { Express } from "express";
import { config } from "./config";

let sentryInitialized = false;

export const isSentryEnabled = (): boolean => sentryInitialized;

export const initSentry = (release?: string): boolean => {
  if (sentryInitialized) return true;
  const dsn = config.sentry.dsn;
  if (!dsn) return false;

  Sentry.init({
    dsn,
    environment: config.sentry.environment,
    release:
      release && release !== "unknown"
        ? `excalidash-backend@${release}`
        : undefined,
    integrations: [
      Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
    ],
    tracesSampleRate: config.sentry.tracesSampleRate,
  });

  sentryInitialized = true;
  console.log(
    `[sentry] Backend monitoring enabled (environment=${config.sentry.environment}, tracesSampleRate=${config.sentry.tracesSampleRate})`,
  );
  return true;
};

export const setupSentryExpressErrorHandler = (app: Express): void => {
  if (!sentryInitialized) return;
  Sentry.setupExpressErrorHandler(app);
};

export const captureSentryException = (
  error: unknown,
  context?: Record<string, unknown>,
): void => {
  if (!sentryInitialized) return;
  if (context) {
    Sentry.captureException(error, { extra: context });
    return;
  }
  Sentry.captureException(error);
};

export const flushSentry = async (timeoutMs = 2000): Promise<void> => {
  if (!sentryInitialized) return;
  try {
    await Sentry.flush(timeoutMs);
  } catch (err) {
    console.error("[sentry] Failed to flush events during shutdown:", err);
  }
};

export type SentryMonitorConfig = Parameters<typeof Sentry.withMonitor>[2];

export const withSentryMonitor = <T>(
  monitorSlug: string,
  callback: () => T,
  monitorConfig?: SentryMonitorConfig,
): T => {
  if (!sentryInitialized) {
    return callback();
  }
  return Sentry.withMonitor(monitorSlug, callback, monitorConfig);
};
