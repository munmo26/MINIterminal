"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import CommandBar from "@/components/terminal/CommandBar";
import CompPane from "@/components/terminal/CompPane";
import RiskPane from "@/components/terminal/RiskPane";
import ValPane from "@/components/terminal/ValPane";
import PortPane from "@/components/terminal/PortPane";
import CrvPane from "@/components/terminal/CrvPane";
import CfPane from "@/components/terminal/CfPane";
import GptrPane from "@/components/terminal/GptrPane";
import FinancialsPane from "@/components/terminal/FinancialsPane";
import FontSettingsModal from "@/components/terminal/FontSettingsModal";
import GuideModal from "@/components/terminal/GuideModal";
import TearSheetModal from "@/components/terminal/TearSheetModal";
import MetricsPane from "@/components/terminal/MetricsPane";
import PaneFrame from "@/components/terminal/PaneFrame";
import PeerPane from "@/components/terminal/PeerPane";
import PriceChartPane from "@/components/terminal/PriceChartPane";
import ScreenerPane from "@/components/terminal/ScreenerPane";
import SegmentsPane from "@/components/terminal/SegmentsPane";
import {
  applyFontSettingsToDom,
  clearWorkspaceState,
  createDefaultWorkspace,
  getOrderedGroupLayout,
  loadFontSettings,
  loadWorkspaceState,
  resolveMonoFontForCanvas,
  saveFontSettings,
  saveWorkspaceState,
  type FontSettings,
  type PersistedWorkspace,
} from "@/lib/storage";
import type {
  BenchmarkPayload,
  LayoutMode,
  ModuleId,
  PaneState,
  ScreenerPayload,
  SymbolBundle,
} from "@/lib/types";

interface Props {
  initialData: ScreenerPayload;
}

const emptySubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function TerminalWorkspaceClient({ initialData }: Props) {
  const defaultSym = initialData.rows[0]?.symbol ?? "AAPL";

  const validSymbols = useMemo(
    () => new Set(initialData.rows.map((r) => r.symbol)),
    [initialData.rows]
  );

  const rowBySymbol = useMemo(
    () => new Map(initialData.rows.map((r) => [r.symbol, r])),
    [initialData.rows]
  );

  const [workspace, setWorkspace] = useState<PersistedWorkspace>(() =>
    loadWorkspaceState(defaultSym, validSymbols)
  );
  const [workspaceResetVersion, setWorkspaceResetVersion] = useState(0);

  const [fontSettings, setFontSettings] = useState<FontSettings>(() =>
    loadFontSettings()
  );
  const [fontModalOpen, setFontModalOpen] = useState(false);
  const [guideModalOpen, setGuideModalOpen] = useState(false);
  const [tearSheetOpen, setTearSheetOpen] = useState(false);

  const [bundles, setBundles] = useState<Record<string, SymbolBundle>>({});
  const [bundleErrors, setBundleErrors] = useState<Record<string, string>>({});
  const inFlightRef = useRef<Set<string>>(new Set());
  const bundlesRef = useRef<Record<string, SymbolBundle>>({});
  const bundleErrorsRef = useRef<Record<string, string>>({});
  const [benchmark, setBenchmark] = useState<BenchmarkPayload | null>(null);
  const benchmarkRequestedRef = useRef(false);

  useEffect(() => {
    bundlesRef.current = bundles;
  }, [bundles]);

  useEffect(() => {
    bundleErrorsRef.current = bundleErrors;
  }, [bundleErrors]);

  const requestSymbols = useCallback((syms: string[]) => {
    for (const raw of syms) {
      const sym = raw.trim().toUpperCase();
      if (
        !sym ||
        bundlesRef.current[sym] ||
        bundleErrorsRef.current[sym] ||
        inFlightRef.current.has(sym)
      ) {
        continue;
      }
      inFlightRef.current.add(sym);
      fetch(`/api/symbol/${encodeURIComponent(sym)}`)
        .then(async (res) => {
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const data = (await res.json()) as SymbolBundle;
          setBundles((prev) => ({ ...prev, [sym]: data }));
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : "Failed to load symbol";
          setBundleErrors((prev) => ({ ...prev, [sym]: msg }));
        })
        .finally(() => {
          inFlightRef.current.delete(sym);
        });
    }
  }, []);

  const retrySymbol = useCallback(
    (raw: string) => {
      const sym = raw.trim().toUpperCase();
      if (!sym) return;
      if (sym in bundleErrorsRef.current) {
        const next = { ...bundleErrorsRef.current };
        delete next[sym];
        bundleErrorsRef.current = next;
      }
      setBundleErrors((prev) => {
        if (!(sym in prev)) return prev;
        const next = { ...prev };
        delete next[sym];
        return next;
      });
      requestSymbols([sym]);
    },
    [requestSymbols]
  );

  // Persist workspace state on every change
  useEffect(() => {
    saveWorkspaceState(workspace);
  }, [workspace]);

  // Apply and persist font settings on mount & change
  useEffect(() => {
    applyFontSettingsToDom(fontSettings);
    saveFontSettings(fontSettings);
  }, [fontSettings]);

  const canvasMonoFont = useMemo(
    () => resolveMonoFontForCanvas(fontSettings),
    [fontSettings]
  );

  const { layout, activeSymbol, activePaneId, maximizedPaneId, panes, panelLayouts } =
    workspace;

  const visiblePaneIds = useMemo(() => {
    if (maximizedPaneId) return new Set([maximizedPaneId]);
    if (layout === "1") return new Set(["p1"]);
    if (layout === "2H" || layout === "2V") return new Set(["p1", "p2"]);
    return new Set(["p1", "p2", "p3", "p4"]);
  }, [layout, maximizedPaneId]);

  const neededSymbols = useMemo(() => {
    const set = new Set<string>();
    for (const p of panes) {
      if (!visiblePaneIds.has(p.id)) continue;
      if (p.module === "PX" || p.module === "MET" || p.module === "FIN" || p.module === "SEG" || p.module === "COMP" || p.module === "RISK" || p.module === "VAL" || p.module === "PORT" || p.module === "CF" || p.module === "GPTR") {
        set.add(p.linked ? activeSymbol : p.symbol);
      }
    }
    return Array.from(set);
  }, [panes, visiblePaneIds, activeSymbol]);

  useEffect(() => {
    requestSymbols(neededSymbols);
  }, [neededSymbols, requestSymbols]);

  const needsBenchmark = useMemo(
    () =>
      panes.some(
        (p) => visiblePaneIds.has(p.id) && (p.module === "RISK" || p.module === "PORT" || p.module === "CF" || p.module === "GPTR")
      ),
    [panes, visiblePaneIds]
  );

  useEffect(() => {
    if (!needsBenchmark || benchmarkRequestedRef.current) return;
    benchmarkRequestedRef.current = true;
    fetch("/api/benchmark?symbol=SPY")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as BenchmarkPayload;
        setBenchmark(data);
      })
      .catch(() => {
        benchmarkRequestedRef.current = false;
      });
  }, [needsBenchmark]);

  function handleCommand(sym: string | null, mod: ModuleId | null) {
    setWorkspace((prev) => {
      const visibleIds = prev.maximizedPaneId
        ? [prev.maximizedPaneId]
        : prev.layout === "1"
          ? ["p1"]
          : prev.layout === "2H" || prev.layout === "2V"
            ? ["p1", "p2"]
            : ["p1", "p2", "p3", "p4"];
      const targetPaneId = visibleIds.includes(prev.activePaneId)
        ? prev.activePaneId
        : visibleIds[0];
      return {
        ...prev,
        activeSymbol: sym ?? prev.activeSymbol,
        activePaneId: targetPaneId,
        panes: mod
          ? prev.panes.map((p) =>
              p.id === targetPaneId
                ? { ...p, module: mod, symbol: sym ?? p.symbol }
                : p
            )
          : prev.panes,
      };
    });
  }

  function updatePane(id: string, patch: Partial<PaneState>) {
    setWorkspace((prev) => ({
      ...prev,
      panes: prev.panes.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  }

  function saveGroupLayout(groupKey: string, nextLayout: Record<string, number>) {
    setWorkspace((prev) => ({
      ...prev,
      panelLayouts: {
        ...prev.panelLayouts,
        [groupKey]: nextLayout,
      },
    }));
  }

  function handleResetWorkspace() {
    clearWorkspaceState();
    setWorkspace(createDefaultWorkspace(defaultSym));
    setWorkspaceResetVersion((v) => v + 1);
    setFontModalOpen(false);
  }

  function renderPaneContent(pane: PaneState) {
    const sym = pane.linked ? activeSymbol : pane.symbol;

    if (pane.module === "SCR") {
      return (
        <ScreenerPane
          rows={initialData.rows}
          sectors={initialData.sectors}
          activeSymbol={activeSymbol}
          onSelectSymbol={(s) =>
            setWorkspace((prev) => ({ ...prev, activeSymbol: s }))
          }
        />
      );
    }

    if (pane.module === "CRV") {
      return (
        <CrvPane
          initialSnapshot={initialData.macroSnapshot}
          monoFontFamily={canvasMonoFont}
        />
      );
    }

    if (pane.module === "PEER") {
      return (
        <PeerPane
          rows={initialData.rows}
          activeSymbol={sym}
          onSelectSymbol={(s) =>
            pane.linked
              ? setWorkspace((prev) => ({ ...prev, activeSymbol: s }))
              : updatePane(pane.id, { symbol: s })
          }
        />
      );
    }

    const bundle = bundles[sym];
    const err = bundleErrors[sym];

    if (err) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-1 p-4 font-mono text-xs text-rose-400">
          Failed to load {sym}: {err}
        
          <button
            type="button"
            onClick={() => retrySymbol(sym)}
            className="mt-2 rounded border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 font-mono text-[10px] font-semibold text-amber-300 hover:bg-amber-500/25"
          >
            RETRY {sym}
          </button>
        </div>
      );
    }

    if (!bundle) {
      return (
        <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-slate-400">
          <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
          <span>Loading {sym} bundle from Neon cache...</span>
        </div>
      );
    }

    if (pane.module === "MET") {
      return <MetricsPane bundle={bundle} />;
    }

    if (pane.module === "FIN") {
      return <FinancialsPane bundle={bundle} />;
    }

    if (pane.module === "SEG") {
      return <SegmentsPane bundle={bundle} />;
    }

    if (pane.module === "COMP") {
      return (
        <CompPane
          bundle={bundle}
          rows={initialData.rows}
          validSymbols={validSymbols}
          bundles={bundles}
          bundleErrors={bundleErrors}
          monoFontFamily={canvasMonoFont}
          onRequestSymbols={requestSymbols}
        />
      );
    }

    if (pane.module === "RISK") {
      return (
        <RiskPane
          bundle={bundle}
          benchmark={benchmark}
          macroSnapshot={initialData.macroSnapshot}
          rows={initialData.rows}
          validSymbols={validSymbols}
          bundles={bundles}
          bundleErrors={bundleErrors}
          monoFontFamily={canvasMonoFont}
          onRequestSymbols={requestSymbols}
        />
      );
    }

    if (pane.module === "VAL") {
      return <ValPane bundle={bundle} macroSnapshot={initialData.macroSnapshot} rows={initialData.rows} />;
    }

    if (pane.module === "CF") {
      return <CfPane bundle={bundle} benchmark={benchmark} />;
    }

    if (pane.module === "GPTR") {
      return <GptrPane bundle={bundle} benchmark={benchmark} />;
    }

    if (pane.module === "PORT") {
      return (
        <PortPane
          activeSymbol={sym}
          benchmark={benchmark}
          macroSnapshot={initialData.macroSnapshot}
          rows={initialData.rows}
          validSymbols={validSymbols}
          bundles={bundles}
          bundleErrors={bundleErrors}
          monoFontFamily={canvasMonoFont}
          onRequestSymbols={requestSymbols}
        />
      );
    }

    return <PriceChartPane bundle={bundle} monoFontFamily={canvasMonoFont} />;
  }

  function renderPane(id: string) {
    const pane = panes.find((p) => p.id === id);
    if (!pane) return null;
    const effectiveSymbol = pane.linked ? activeSymbol : pane.symbol;
    return (
      <PaneFrame
        pane={pane}
        effectiveSymbol={effectiveSymbol}
        isActive={activePaneId === pane.id}
        isMaximized={maximizedPaneId === pane.id}
        validSymbols={validSymbols}
        onFocus={() => setWorkspace((prev) => ({ ...prev, activePaneId: pane.id }))}
        onModuleChange={(mod) => updatePane(pane.id, { module: mod })}
        onToggleLink={() =>
          updatePane(pane.id, {
            linked: !pane.linked,
            symbol: pane.linked ? activeSymbol : pane.symbol,
          })
        }
        onToggleMaximize={() =>
          setWorkspace((prev) => ({
            ...prev,
            maximizedPaneId: prev.maximizedPaneId === pane.id ? null : pane.id,
          }))
        }
        onLocalSymbolChange={(sym) => updatePane(pane.id, { symbol: sym })}
      >
        {renderPaneContent(pane)}
      </PaneFrame>
    );
  }

  const hSep =
    "w-[4px] bg-[#090B0E] hover:bg-amber-500/80 active:bg-amber-400 transition-colors cursor-col-resize";
  const vSep =
    "h-[4px] bg-[#090B0E] hover:bg-amber-500/80 active:bg-amber-400 transition-colors cursor-row-resize";

  const layout2H = getOrderedGroupLayout(panelLayouts["2H"], ["2h-p1", "2h-p2"]);
  const layout2V = getOrderedGroupLayout(panelLayouts["2V"], ["2v-p1", "2v-p2"]);
  const layout4QOuter = getOrderedGroupLayout(panelLayouts["4Q-outer"], [
    "4q-row-top",
    "4q-row-bot",
  ]);
  const layout4QTop = getOrderedGroupLayout(panelLayouts["4Q-top"], ["4q-p1", "4q-p2"]);
  const layout4QBot = getOrderedGroupLayout(panelLayouts["4Q-bot"], ["4q-p3", "4q-p4"]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090B0E] print:block print:h-auto print:w-auto print:overflow-visible print:bg-white">
      <CommandBar
        activeSymbol={activeSymbol}
        activeRow={rowBySymbol.get(activeSymbol)}
        validSymbols={validSymbols}
        layout={layout}
        latestCalcDate={initialData.latestCalcDate}
        onLayoutChange={(m: LayoutMode) =>
          setWorkspace((prev) => {
            const visibleIds =
              m === "1"
                ? ["p1"]
                : m === "2H" || m === "2V"
                  ? ["p1", "p2"]
                  : ["p1", "p2", "p3", "p4"];
            const nextActive = visibleIds.includes(prev.activePaneId)
              ? prev.activePaneId
              : visibleIds[0];
            return { ...prev, layout: m, maximizedPaneId: null, activePaneId: nextActive };
          })
        }
        onCommand={handleCommand}
        onOpenFontSettings={() => setFontModalOpen(true)}
        onOpenGuide={() => setGuideModalOpen(true)}
        onOpenTearSheet={() => {
          requestSymbols([activeSymbol]);
          setTearSheetOpen(true);
        }}
      />

      <main className="min-h-0 flex-1 p-1 print:hidden" key={workspaceResetVersion}>
        {maximizedPaneId ? (
          <div className="h-full w-full">{renderPane(maximizedPaneId)}</div>
        ) : layout === "1" ? (
          <div className="h-full w-full">{renderPane("p1")}</div>
        ) : layout === "2H" ? (
          <Group
            id="grp-2h"
            orientation="horizontal"
            defaultLayout={layout2H}
            onLayoutChanged={(l) => saveGroupLayout("2H", l)}
            className="h-full w-full"
          >
            <Panel id="2h-p1" defaultSize="50%" minSize="20%">
              {renderPane("p1")}
            </Panel>
            <Separator className={hSep} />
            <Panel id="2h-p2" defaultSize="50%" minSize="20%">
              {renderPane("p2")}
            </Panel>
          </Group>
        ) : layout === "2V" ? (
          <Group
            id="grp-2v"
            orientation="vertical"
            defaultLayout={layout2V}
            onLayoutChanged={(l) => saveGroupLayout("2V", l)}
            className="h-full w-full"
          >
            <Panel id="2v-p1" defaultSize="50%" minSize="20%">
              {renderPane("p1")}
            </Panel>
            <Separator className={vSep} />
            <Panel id="2v-p2" defaultSize="50%" minSize="20%">
              {renderPane("p2")}
            </Panel>
          </Group>
        ) : (
          <Group
            id="grp-4q-outer"
            orientation="vertical"
            defaultLayout={layout4QOuter}
            onLayoutChanged={(l) => saveGroupLayout("4Q-outer", l)}
            className="h-full w-full"
          >
            <Panel id="4q-row-top" defaultSize="52%" minSize="20%">
              <Group
                id="grp-4q-top"
                orientation="horizontal"
                defaultLayout={layout4QTop}
                onLayoutChanged={(l) => saveGroupLayout("4Q-top", l)}
                className="h-full w-full"
              >
                <Panel id="4q-p1" defaultSize="52%" minSize="20%">
                  {renderPane("p1")}
                </Panel>
                <Separator className={hSep} />
                <Panel id="4q-p2" defaultSize="48%" minSize="20%">
                  {renderPane("p2")}
                </Panel>
              </Group>
            </Panel>
            <Separator className={vSep} />
            <Panel id="4q-row-bot" defaultSize="48%" minSize="20%">
              <Group
                id="grp-4q-bot"
                orientation="horizontal"
                defaultLayout={layout4QBot}
                onLayoutChanged={(l) => saveGroupLayout("4Q-bot", l)}
                className="h-full w-full"
              >
                <Panel id="4q-p3" defaultSize="50%" minSize="20%">
                  {renderPane("p3")}
                </Panel>
                <Separator className={hSep} />
                <Panel id="4q-p4" defaultSize="50%" minSize="20%">
                  {renderPane("p4")}
                </Panel>
              </Group>
            </Panel>
          </Group>
        )}
      </main>

      <FontSettingsModal
        open={fontModalOpen}
        settings={fontSettings}
        onChange={setFontSettings}
        onResetWorkspace={handleResetWorkspace}
        onClose={() => setFontModalOpen(false)}
      />

      <GuideModal
        open={guideModalOpen}
        onClose={() => setGuideModalOpen(false)}
      />

      {tearSheetOpen && (
        <TearSheetModal
          symbol={activeSymbol}
          row={rowBySymbol.get(activeSymbol) ?? null}
          allRows={initialData.rows}
          bundle={bundles[activeSymbol] ?? null}
          loading={!bundles[activeSymbol] && !bundleErrors[activeSymbol]}
          error={bundleErrors[activeSymbol] ?? null}
          latestCalcDate={initialData.latestCalcDate}
          onClose={() => setTearSheetOpen(false)}
        />
      )}
    </div>
  );
}

export default function TerminalWorkspace({ initialData }: Props) {
  const isClient = useSyncExternalStore(
    emptySubscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  if (!isClient) {
    return (
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090B0E]">
        <header className="flex h-11 shrink-0 items-center border-b border-[#232A34] bg-[#0D1015] px-3 font-mono text-xs text-amber-400">
          SP100 TERM · Restoring workspace...
        </header>
      </div>
    );
  }

  return <TerminalWorkspaceClient initialData={initialData} />;
}