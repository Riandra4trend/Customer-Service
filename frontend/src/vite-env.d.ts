/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API origin; empty (default) means same origin through the dev proxy / reverse proxy. */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
