import type { EnvVarSpec } from "./types";

/**
 * Build-time variables consumed by the Vite frontend (not the backend).
 * Declared docsOnly so they are never emitted into backend/.env.example or
 * parsed by the backend. The metadata remains available to future docs tooling.
 */
export const frontendEnv: readonly EnvVarSpec[] = [
  {
    name: "VITE_API_URL",
    group: "Frontend (build-time)",
    kind: "string",
    default: "/api",
    docsOnly: true,
    doc: "Base URL the frontend uses to reach the backend API. Keep /api so requests stay same-origin (proxied by Vite in dev and nginx in production), avoiding CORS.",
  },
  {
    name: "VITE_EXCALIDASH_UI_FONT_FAMILY",
    group: "Frontend (build-time)",
    kind: "string",
    default: "Excalifont",
    docsOnly: true,
    doc: "Optional app-shell display font family override. Falls back to Excalifont when unset.",
  },
  {
    name: "VITE_EXCALIDASH_UI_FONT_URL",
    group: "Frontend (build-time)",
    kind: "string",
    docsOnly: true,
    doc: "Optional self-hosted WOFF2 URL for the display font; when set, a matching @font-face is injected for VITE_EXCALIDASH_UI_FONT_FAMILY.",
  },
  {
    name: "VITE_SENTRY_DSN",
    group: "Frontend (build-time)",
    kind: "string",
    docsOnly: true,
    doc: "Sentry DSN for frontend error tracking and tracing. Leave unset to disable Sentry (can also be supplied at runtime in Docker).",
    example: "https://examplePublicKey@o0.ingest.sentry.io/0",
  },
  {
    name: "VITE_SENTRY_ENVIRONMENT",
    group: "Frontend (build-time)",
    kind: "string",
    docsOnly: true,
    doc: "Optional Sentry environment tag for frontend events.",
    example: "production",
  },
  {
    name: "VITE_SENTRY_TRACES_SAMPLE_RATE",
    group: "Frontend (build-time)",
    kind: "number",
    default: "0.1",
    docsOnly: true,
    doc: "Frontend Sentry tracing sample rate between 0 and 1 (0 disables tracing).",
  },
];
