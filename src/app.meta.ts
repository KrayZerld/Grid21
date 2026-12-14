export interface AppMeta {
  /** Product display name (4 letters + 2 digits, e.g. "Grid21") */
  readonly name: string;
  /** Uppercase masthead word (e.g. "GRID") */
  readonly brandWord: string;
  /** Unique 2-digit product code (e.g. "21") */
  readonly code: string;
  /** Single-line English colophon subtitle */
  readonly subtitle: string;
  /** SPDX license label */
  readonly license: string;
  /** Author attribution */
  readonly authors: string;
  /** Homepage URL shown in Colophon copy strip */
  readonly homepage: string;
  /** Contact email shown in Colophon copy strip */
  readonly email: string;
  /**
   * Surface mode:
   * - "dual": Neutral Paper Light + Industrial Charcoal Dark (default)
   * - "darkroom": Always-dark gallery canvas (like Aria01)
   */
  readonly surfacePreset: "dual" | "darkroom";
  /** Compile-time fallback version injected by Vite */
  readonly version: string;
}

export const APP_META: AppMeta = {
  name: "Grid21",
  brandWord: "GRID",
  code: "21",
  subtitle: "License Apache 2.0 · Offline Desktop Data Workbench",
  license: "APACHE-2.0",
  authors: "KrayZerld & Geminyan & Whispyrm",
  homepage: "https://krayzerld.github.io/",
  email: "Kray7erld@gmail.com",
  surfacePreset: "dual",
  version: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.3.0",
};
