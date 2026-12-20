import type { LayoutMode, ModuleId, PaneState } from "@/lib/types";

export const WORKSPACE_STORAGE_KEY = "sp100.terminal.workspace.v1";
export const FONT_STORAGE_KEY = "sp100.terminal.fonts.v1";

export type MonoPresetId =
  | "jetbrains"
  | "ibm-plex"
  | "fira-code"
  | "roboto-mono"
  | "source-code"
  | "system"
  | "custom";

export type SansPresetId =
  | "inter"
  | "ibm-plex-sans"
  | "roboto"
  | "plus-jakarta"
  | "system"
  | "custom";

export type FontSizeScale = "sm" | "md" | "lg";

export interface FontSettings {
  monoPreset: MonoPresetId;
  customMono: string;
  sansPreset: SansPresetId;
  customSans: string;
  fontSize: FontSizeScale;
}

export interface PersistedWorkspace {
  layout: LayoutMode;
  activeSymbol: string;
  activePaneId: string;
  maximizedPaneId: string | null;
  panes: PaneState[];
  panelLayouts: Record<string, Record<string, number>>;
}

export const MONO_PRESETS: { id: MonoPresetId; label: string; cssVar: string | null }[] = [
  { id: "jetbrains", label: "JetBrains Mono", cssVar: "--font-jetbrains-mono" },
  { id: "ibm-plex", label: "IBM Plex Mono", cssVar: "--font-ibm-plex-mono" },
  { id: "fira-code", label: "Fira Code", cssVar: "--font-fira-code" },
  { id: "roboto-mono", label: "Roboto Mono", cssVar: "--font-roboto-mono" },
  { id: "source-code", label: "Source Code Pro", cssVar: "--font-source-code-pro" },
  { id: "system", label: "System Monospace", cssVar: null },
  { id: "custom", label: "Custom Local Font...", cssVar: null },
];

export const SANS_PRESETS: { id: SansPresetId; label: string; cssVar: string | null }[] = [
  { id: "inter", label: "Inter", cssVar: "--font-inter" },
  { id: "ibm-plex-sans", label: "IBM Plex Sans", cssVar: "--font-ibm-plex-sans" },
  { id: "roboto", label: "Roboto", cssVar: "--font-roboto" },
  { id: "plus-jakarta", label: "Plus Jakarta Sans", cssVar: "--font-plus-jakarta-sans" },
  { id: "system", label: "System UI", cssVar: null },
  { id: "custom", label: "Custom Local Font...", cssVar: null },
];

export const DEFAULT_FONT_SETTINGS: FontSettings = {
  monoPreset: "jetbrains",
  customMono: "",
  sansPreset: "inter",
  customSans: "",
  fontSize: "md",
};

const VALID_LAYOUTS = new Set<LayoutMode>(["1", "2H", "2V", "4Q"]);
const VALID_MODULES = new Set<ModuleId>(["SCR", "PX", "MET", "FIN", "PEER", "SEG", "COMP", "RISK", "VAL", "PORT", "CRV", "CF", "GPTR"]);
const VALID_PANE_IDS = new Set(["p1", "p2", "p3", "p4"]);
const VALID_MONO = new Set<MonoPresetId>(MONO_PRESETS.map((p) => p.id));
const VALID_SANS = new Set<SansPresetId>(SANS_PRESETS.map((p) => p.id));
const VALID_SIZES = new Set<FontSizeScale>(["sm", "md", "lg"]);

function sanitizeCustomFontName(raw: string): string {
  return raw.replace(/["';{}<>\\]/g, "").trim();
}

export function buildMonoCssValue(settings: FontSettings): string {
  const fallback = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  if (settings.monoPreset === "custom") {
    const clean = sanitizeCustomFontName(settings.customMono);
    return clean ? `"${clean}", ${fallback}` : fallback;
  }
  const preset = MONO_PRESETS.find((p) => p.id === settings.monoPreset);
  if (preset?.cssVar) {
    return `var(${preset.cssVar}), ${fallback}`;
  }
  return fallback;
}

export function buildSansCssValue(settings: FontSettings): string {
  const fallback = "ui-sans-serif, system-ui, -apple-system, sans-serif";
  if (settings.sansPreset === "custom") {
    const clean = sanitizeCustomFontName(settings.customSans);
    return clean ? `"${clean}", ${fallback}` : fallback;
  }
  const preset = SANS_PRESETS.find((p) => p.id === settings.sansPreset);
  if (preset?.cssVar) {
    return `var(${preset.cssVar}), ${fallback}`;
  }
  return fallback;
}

export function applyFontSettingsToDom(settings: FontSettings): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.setProperty("--terminal-font-mono", buildMonoCssValue(settings));
  root.style.setProperty("--terminal-font-sans", buildSansCssValue(settings));
  root.dataset.fontSize = settings.fontSize;
}

export function resolveMonoFontForCanvas(settings: FontSettings): string {
  const fallback = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  if (typeof window === "undefined") return fallback;
  if (settings.monoPreset === "custom") {
    const clean = sanitizeCustomFontName(settings.customMono);
    return clean ? `"${clean}", ${fallback}` : fallback;
  }
  const preset = MONO_PRESETS.find((p) => p.id === settings.monoPreset);
  if (preset?.cssVar) {
    const resolved = getComputedStyle(document.documentElement)
      .getPropertyValue(preset.cssVar)
      .trim();
    if (resolved) return `${resolved}, ${fallback}`;
  }
  return fallback;
}

export function loadFontSettings(): FontSettings {
  if (typeof window === "undefined") return DEFAULT_FONT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(FONT_STORAGE_KEY);
    if (!raw) return DEFAULT_FONT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<FontSettings>;
    return {
      monoPreset:
        parsed.monoPreset && VALID_MONO.has(parsed.monoPreset)
          ? parsed.monoPreset
          : DEFAULT_FONT_SETTINGS.monoPreset,
      customMono: typeof parsed.customMono === "string" ? parsed.customMono : "",
      sansPreset:
        parsed.sansPreset && VALID_SANS.has(parsed.sansPreset)
          ? parsed.sansPreset
          : DEFAULT_FONT_SETTINGS.sansPreset,
      customSans: typeof parsed.customSans === "string" ? parsed.customSans : "",
      fontSize:
        parsed.fontSize && VALID_SIZES.has(parsed.fontSize)
          ? parsed.fontSize
          : DEFAULT_FONT_SETTINGS.fontSize,
    };
  } catch {
    return DEFAULT_FONT_SETTINGS;
  }
}

export function saveFontSettings(settings: FontSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FONT_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function createDefaultWorkspace(defaultSymbol: string): PersistedWorkspace {
  return {
    layout: "4Q",
    activeSymbol: defaultSymbol,
    activePaneId: "p1",
    maximizedPaneId: null,
    panes: [
      { id: "p1", module: "SCR", symbol: defaultSymbol, linked: true },
      { id: "p2", module: "PX", symbol: defaultSymbol, linked: true },
      { id: "p3", module: "MET", symbol: defaultSymbol, linked: true },
      { id: "p4", module: "FIN", symbol: defaultSymbol, linked: true },
    ],
    panelLayouts: {},
  };
}

export function loadWorkspaceState(
  defaultSymbol: string,
  validSymbols: Set<string>
): PersistedWorkspace {
  const fallback = createDefaultWorkspace(defaultSymbol);
  if (typeof window === "undefined") return fallback;

  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;

    const layout: LayoutMode =
      parsed.layout && VALID_LAYOUTS.has(parsed.layout) ? parsed.layout : fallback.layout;

    const activeSymbol =
      typeof parsed.activeSymbol === "string" && validSymbols.has(parsed.activeSymbol)
        ? parsed.activeSymbol
        : defaultSymbol;

    const activePaneId =
      typeof parsed.activePaneId === "string" && VALID_PANE_IDS.has(parsed.activePaneId)
        ? parsed.activePaneId
        : "p1";

    const maximizedPaneId =
      typeof parsed.maximizedPaneId === "string" && VALID_PANE_IDS.has(parsed.maximizedPaneId)
        ? parsed.maximizedPaneId
        : null;

    const savedPaneMap = new Map<string, Partial<PaneState>>();
    if (Array.isArray(parsed.panes)) {
      for (const p of parsed.panes) {
        if (p && typeof p.id === "string" && VALID_PANE_IDS.has(p.id)) {
          savedPaneMap.set(p.id, p);
        }
      }
    }

    const panes: PaneState[] = fallback.panes.map((defPane) => {
      const saved = savedPaneMap.get(defPane.id);
      if (!saved) return { ...defPane, symbol: activeSymbol };
      const mod =
        saved.module && VALID_MODULES.has(saved.module) ? saved.module : defPane.module;
      const sym =
        typeof saved.symbol === "string" && validSymbols.has(saved.symbol)
          ? saved.symbol
          : activeSymbol;
      const linked = typeof saved.linked === "boolean" ? saved.linked : defPane.linked;
      return { id: defPane.id, module: mod, symbol: sym, linked };
    });

    const panelLayouts: Record<string, Record<string, number>> = {};
    if (parsed.panelLayouts && typeof parsed.panelLayouts === "object") {
      for (const [groupKey, map] of Object.entries(parsed.panelLayouts)) {
        if (!map || typeof map !== "object") continue;
        const cleanMap: Record<string, number> = {};
        for (const [panelId, val] of Object.entries(map)) {
          if (typeof val === "number" && Number.isFinite(val) && val > 0 && val <= 100) {
            cleanMap[panelId] = val;
          }
        }
        if (Object.keys(cleanMap).length > 0) {
          panelLayouts[groupKey] = cleanMap;
        }
      }
    }

    return {
      layout,
      activeSymbol,
      activePaneId,
      maximizedPaneId,
      panes,
      panelLayouts,
    };
  } catch {
    return fallback;
  }
}

export function saveWorkspaceState(state: PersistedWorkspace): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function clearWorkspaceState(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function getOrderedGroupLayout(
  saved: Record<string, number> | undefined,
  expectedIds: string[]
): Record<string, number> | undefined {
  if (!saved) return undefined;
  const ordered: Record<string, number> = {};
  let sum = 0;
  for (const id of expectedIds) {
    const val = saved[id];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 10) {
      return undefined;
    }
    ordered[id] = val;
    sum += val;
  }
  if (sum < 95 || sum > 105) return undefined;
  return ordered;
}