import type { EnvVarSpec } from "./types";

export const sentryEnv: readonly EnvVarSpec[] = [
  {
    name: "SENTRY_DSN",
    group: "Sentry",
    kind: "string",
    doc: "Sentry DSN for backend error tracking and tracing. Leave unset to disable Sentry.",
    example: "https://examplePublicKey@o0.ingest.sentry.io/0",
  },
  {
    name: "SENTRY_ENVIRONMENT",
    group: "Sentry",
    kind: "string",
    doc: "Environment tag sent to Sentry (defaults to NODE_ENV).",
    example: "production",
  },
  {
    name: "SENTRY_TRACES_SAMPLE_RATE",
    group: "Sentry",
    kind: "number",
    default: "0.1",
    doc: "Performance tracing sample rate between 0 and 1 (0 disables tracing).",
  },
];
