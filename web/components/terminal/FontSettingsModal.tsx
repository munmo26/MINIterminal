"use client";

import { useEffect } from "react";
import { RotateCcw, Type, X } from "lucide-react";
import {
  DEFAULT_FONT_SETTINGS,
  MONO_PRESETS,
  SANS_PRESETS,
  type FontSettings,
  type FontSizeScale,
} from "@/lib/storage";

interface Props {
  open: boolean;
  settings: FontSettings;
  onChange: (next: FontSettings) => void;
  onResetWorkspace: () => void;
  onClose: () => void;
}

export default function FontSettingsModal({
  open,
  settings,
  onChange,
  onResetWorkspace,
  onClose,
}: Props) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const sizes: { id: FontSizeScale; label: string; desc: string }[] = [
    { id: "sm", label: "COMPACT", desc: "High density" },
    { id: "md", label: "STANDARD", desc: "Default" },
    { id: "lg", label: "LARGE", desc: "Easier reading" },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg overflow-hidden rounded border border-amber-500/50 bg-[#0F1318] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#232A34] bg-[#141922] px-3.5 py-2.5">
          <div className="flex items-center gap-2 font-mono text-xs font-bold tracking-wider text-amber-400">
            <Type className="h-4 w-4" />
            <span>TYPOGRAPHY {"&"} WORKSPACE SETTINGS</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-[#1E2633] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 p-4 text-xs">
          {/* Monospace Font (Numbers, Tables, Charts) */}
          <div className="space-y-1.5">
            <label className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              Data {"&"} Numbers Font (Monospace)
            </label>
            <select
              value={settings.monoPreset}
              onChange={(e) =>
                onChange({
                  ...settings,
                  monoPreset: e.target.value as FontSettings["monoPreset"],
                })
              }
              className="w-full rounded border border-[#283140] bg-[#07090C] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
            >
              {MONO_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {settings.monoPreset === "custom" && (
              <input
                type="text"
                value={settings.customMono}
                onChange={(e) => onChange({ ...settings, customMono: e.target.value })}
                placeholder="Installed font name (e.g. Consolas, Cascadia Code, Vazirmatn)"
                className="w-full rounded border border-amber-500/50 bg-[#07090C] px-2.5 py-1.5 font-mono text-xs text-amber-200 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            )}
          </div>

          {/* UI Sans Font */}
          <div className="space-y-1.5">
            <label className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-sky-300">
              UI {"&"} Labels Font (Sans-Serif)
            </label>
            <select
              value={settings.sansPreset}
              onChange={(e) =>
                onChange({
                  ...settings,
                  sansPreset: e.target.value as FontSettings["sansPreset"],
                })
              }
              className="w-full rounded border border-[#283140] bg-[#07090C] px-2.5 py-1.5 font-sans text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
            >
              {SANS_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {settings.sansPreset === "custom" && (
              <input
                type="text"
                value={settings.customSans}
                onChange={(e) => onChange({ ...settings, customSans: e.target.value })}
                placeholder="Installed font name (e.g. Segoe UI, Vazirmatn, Tahoma)"
                className="w-full rounded border border-sky-500/50 bg-[#07090C] px-2.5 py-1.5 font-sans text-xs text-sky-200 placeholder-slate-500 focus:border-sky-400 focus:outline-none"
              />
            )}
          </div>

          {/* Density / Size */}
          <div className="space-y-1.5">
            <label className="block font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Table {"&"} Text Scale
            </label>
            <div className="grid grid-cols-3 gap-2">
              {sizes.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onChange({ ...settings, fontSize: s.id })}
                  className={`rounded border px-2.5 py-1.5 text-left transition-colors ${
                    settings.fontSize === s.id
                      ? "border-amber-500 bg-amber-500/15 text-amber-200"
                      : "border-[#232A34] bg-[#0B0E13] text-slate-400 hover:border-slate-600 hover:text-slate-200"
                  }`}
                >
                  <div className="font-mono text-[11px] font-semibold">{s.label}</div>
                  <div className="font-sans text-[10px] text-slate-500">{s.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Live Preview */}
          <div className="rounded border border-[#232A34] bg-[#0B0E13] p-2.5">
            <div className="mb-1.5 font-mono text-[10px] text-slate-500">LIVE PREVIEW</div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-sans text-xs font-semibold text-slate-100">
                  Apple Inc. · Information Technology
                </div>
                <div className="font-sans text-[11px] text-slate-400">
                  SEC EDGAR XBRL Point-in-Time Fundamentals
                </div>
              </div>
              <div className="text-right font-mono text-xs tabular-nums">
                <div className="font-bold text-sky-400">AAPL $248.13</div>
                <div className="text-[11px] text-emerald-400">
                  ROIC 66.8% · EV/EBIT 31.3x
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#232A34] bg-[#0B0E13] px-3.5 py-2.5 font-mono text-[11px]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChange(DEFAULT_FONT_SETTINGS)}
              className="flex items-center gap-1 rounded border border-[#263040] px-2 py-1 text-slate-300 hover:border-amber-500/50 hover:text-amber-300"
            >
              <RotateCcw className="h-3 w-3" />
              <span>RESET FONTS</span>
            </button>
            <button
              type="button"
              onClick={onResetWorkspace}
              className="rounded border border-rose-500/30 px-2 py-1 text-rose-300 hover:bg-rose-500/15"
            >
              RESET LAYOUT
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
          >
            DONE
          </button>
        </div>
      </div>
    </div>
  );
}