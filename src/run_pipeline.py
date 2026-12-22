import argparse
import subprocess
import sys
import time


def run_step(label: str, cmd: list[str]):
    print(f"\n==================== {label} ====================", flush=True)
    print("CMD:", " ".join(cmd), flush=True)
    t0 = time.perf_counter()
    result = subprocess.run(cmd)
    elapsed = time.perf_counter() - t0
    if result.returncode != 0:
        print(
            f"\nFAILED at stage '{label}' (exit code {result.returncode}) after {elapsed:.1f}s.",
            file=sys.stderr,
            flush=True,
        )
        sys.exit(result.returncode)
    print(f"DONE '{label}' in {elapsed:.1f}s.", flush=True)


def main():
    parser = argparse.ArgumentParser(description="End-to-end S&P 100 fundamentals pipeline orchestrator.")
    parser.add_argument(
        "--mode",
        choices=["daily", "full", "fast"],
        default="daily",
        help="daily: incremental prices+SEC+fallback+ratios+audit | full: forced full sync | fast: prices+ratios+audit",
    )
    parser.add_argument(
        "--full-refresh-prices",
        action="store_true",
        help="Re-download full 2020+ price history to refresh dividend-adjusted adj_close.",
    )
    parser.add_argument(
        "--skip-audit",
        action="store_true",
        help="Skip final audit_data summary.",
    )
    parser.add_argument(
        "--force-insiders",
        action="store_true",
        help="Force full re-fetch & re-parse of all trailing Form 4 XMLs (slow; off by default even in full mode).",
    )
    args = parser.parse_args()

    py = sys.executable
    steps: list[tuple[str, list[str]]] = []

    if args.mode == "full":
        steps.append(("1. Init DB Schema", [py, "-m", "src.init_db"]))
        steps.append(("2. Sync S&P 100 Companies (SEC)", [py, "-m", "src.sync_companies_sec"]))

    price_cmd = [py, "-m", "src.fetch_prices", "--sp100"]
    if args.full_refresh_prices:
        price_cmd.append("--full-refresh")
    steps.append(("Fetch Daily Prices (Yahoo)", price_cmd))

    macro_cmd = [py, "-m", "src.fetch_macro_fred", "--save", "--quiet"]
    if args.mode == "full":
        macro_cmd.append("--force")
    steps.append(("Fetch US Treasury & Macro Rates (FRED)", macro_cmd))

    bench_cmd = [py, "-m", "src.fetch_benchmark_prices", "--save", "--quiet"]
    if args.mode == "full" or args.full_refresh_prices:
        bench_cmd.append("--force")
    steps.append(("Fetch Market Benchmark Prices (SPY)", bench_cmd))

    if args.mode in ("daily", "full"):
        sec_cmd = [py, "-m", "src.fetch_fundamentals_sec", "--save", "--sp100"]
        fb_cmd = [py, "-m", "src.fetch_fundamentals_fallback"]
        if args.mode == "full":
            sec_cmd.append("--force")
            fb_cmd.append("--force")
        steps.append(("Fetch SEC Fundamentals", sec_cmd))
        steps.append(("Apply Fallback Patches (V, GM, BRK-B)", fb_cmd))
        steps.append(("Calculate Accounting Metrics (PIT/TTM)", [py, "-m", "src.calculate_metrics", "--sp100"]))

    ratio_cmd = [py, "-m", "src.calculate_ratios", "--sp100"]
    if args.mode == "full":
        ratio_cmd.append("--full-recalc")
    steps.append(("Calculate TTM/PIT Ratios", ratio_cmd))

    if args.mode in ("daily", "full"):
        seg_cmd = [py, "-m", "src.fetch_segments_sec", "--sp100", "--save", "--quiet"]
        if args.mode == "full":
            seg_cmd.append("--force")
        steps.append(("Fetch SEC Segments (S&P 100 10-K)", seg_cmd))

        fil_cmd = [py, "-m", "src.fetch_filings_sec", "--sp100", "--save", "--quiet"]
        if args.mode == "full":
            fil_cmd.append("--force")
        steps.append(("Fetch SEC Filings & 8-K Events (S&P 100)", fil_cmd))

        ins_cmd = [py, "-m", "src.fetch_insiders_sec", "--sp100", "--save", "--quiet"]
        if args.force_insiders:
            ins_cmd.append("--force")
        steps.append(("Fetch SEC Form 4 Insider Trades (S&P 100)", ins_cmd))

        own_cmd = [py, "-m", "src.fetch_ownership_sec", "--sp100", "--save", "--quiet"]
        if args.mode == "full":
            own_cmd.append("--force")
        steps.append(("Fetch SEC 13D/13G Beneficial Ownership (S&P 100)", own_cmd))

    if not args.skip_audit:
        steps.append(("Audit Data Quality", [py, "-m", "src.audit_data"]))

    t_all = time.perf_counter()
    for label, cmd in steps:
        run_step(label, cmd)

    print(f"\n=== PIPELINE SUCCEEDED ({args.mode}) in {time.perf_counter() - t_all:.1f}s ===", flush=True)


if __name__ == "__main__":
    main()