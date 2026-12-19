import * as Sentry from "@sentry/react";

export interface ExcaliDashRuntimeConfig {
  sentryDsn?: string;
  sentryEnvironment?: string;
  sentryTracesSampleRate?: string | number;
}

declare global {
  interface Window {
    __EXCALIDASH_RUNTIME_CONFIG__?: ExcaliDashRuntimeConfig;
  }
}

let sentryInitialized = false;

const parseSampleRate = (
  value: string | number | undefined,
  fallback: number,
): number => {
  if (value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return fallback;
  return parsed;
};

const getRuntimeConfig = (): ExcaliDashRuntimeConfig =>
  (typeof window !== "undefined" && window.__EXCALIDASH_RUNTIME_CONFIG__) || {};

export const initSentry = (): boolean => {
  if (sentryInitialized) return true;

  const runtime = getRuntimeConfig();
  const dsn = (
    runtime.sentryDsn ||
    import.meta.env.VITE_SENTRY_DSN ||
    ""
  ).trim();
  if (!dsn) return false;

  const environment = (
    runtime.sentryEnvironment ||
    import.meta.env.VITE_SENTRY_ENVIRONMENT ||
    import.meta.env.MODE ||
    "production"
  ).trim();

  const defaultTracesSampleRate = environment === "production" ? 0.1 : 1.0;
  const tracesSampleRate = parseSampleRate(
    runtime.sentryTracesSampleRate !== undefined &&
      runtime.sentryTracesSampleRate !== ""
      ? runtime.sentryTracesSampleRate
      : import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE,
    defaultTracesSampleRate,
  );

  const appVersion = import.meta.env.VITE_APP_VERSION;
  const release = appVersion ? `excalidash-frontend@${appVersion}` : undefined;

  Sentry.init({
    dsn,
    environment,
    release,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration(),
      Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
    ],
    tracesSampleRate,
    tracePropagationTargets: [/^\//],
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1.0,
  });

  sentryInitialized = true;
  return true;
};

export const captureException = (error: unknown): void => {
  if (!sentryInitialized) return;
  Sentry.captureException(error);
};

export { Sentry };
