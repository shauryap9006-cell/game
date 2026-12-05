"""
Verdantia Phase 1 Benchmark Runner & Noise Reporter.
Single-command runner producing deterministic 3-run JSON benchmarks across all routes.

Usage:
  Hardware GPU (Windows 11 laptop - RECOMMENDED for true frame & GPU timings):
    python scripts/run_bench.py --hardware --out bench-results/hardware-baseline.json

  Smoke verification (headless software WebGL2 - verifies schema/determinism ONLY; NOT real GPU timing):
    python scripts/run_bench.py --smoke --out bench-results/smoke-swiftshader.json
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

ALL_ROUTES = [
    "spawn",
    "densest_area",
    "longest_vista",
    "biggest_fight_lights",
    "max_speed_streaming",
]

SKIPPED_ROUTES = {
    "interior": {
        "status": "skipped",
        "reason": "Verdantia buildings use closed-shell exteriors; no walkable interiors exist.",
    }
}


def ensure_server(url: str, port: int) -> subprocess.Popen[bytes] | None:
    try:
        urllib.request.urlopen(url, timeout=2)
        return None
    except Exception:
        pass
    cmd = ["npx", "vite", "--port", str(port), "--host", "127.0.0.1"]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, shell=(sys.platform == "win32"))
    deadline = time.time() + 25
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=2)
            return proc
        except Exception:
            time.sleep(0.3)
    proc.terminate()
    raise RuntimeError(f"Timed out waiting for Vite server at {url}")


def summarize_noise(runs: list[dict[str, Any]]) -> dict[str, Any]:
    if not runs:
        return {}
    p50s = [r["frameMs"]["p50"] for r in runs]
    p95s = [r["frameMs"]["p95"] for r in runs]
    p99s = [r["frameMs"]["p99"] for r in runs]
    maxs = [r["frameMs"]["max"] for r in runs]
    cpus = [r["cpuTotalMs"]["p95"] for r in runs]
    gpus = [r["gpuTotalMs"]["p95"] for r in runs if r.get("gpuTimingSupported") and r.get("gpuTotalMs")]

    def _stats(vals: list[float]) -> dict[str, Any]:
        if not vals:
            return {"n": 0}
        med = statistics.median(vals)
        mean = statistics.fmean(vals)
        sd = statistics.stdev(vals) if len(vals) > 1 else 0.0
        cv = (sd / mean * 100.0) if mean > 1e-6 else 0.0
        return {
            "median": round(med, 3),
            "mean": round(mean, 3),
            "min": round(min(vals), 3),
            "max": round(max(vals), 3),
            "stdev": round(sd, 3),
            "noisePct": round(cv, 2),
        }

    return {
        "frameP50": _stats(p50s),
        "frameP95": _stats(p95s),
        "frameP99": _stats(p99s),
        "frameMax": _stats(maxs),
        "cpuP95": _stats(cpus),
        "gpuP95": _stats(gpus) if gpus else {"note": "EXT_disjoint_timer_query_webgl2 unavailable or disjoint"},
    }


def classify_bottleneck(run: dict[str, Any], is_software: bool) -> str:
    if is_software:
        return "SOFTWARE_RASTERIZER (not hardware GPU; run --hardware on Windows 11 laptop)"
    cpu_p95 = run["cpuTotalMs"]["p95"]
    frame_p95 = run["frameMs"]["p95"]
    frame_max = run["frameMs"]["max"]
    heap_growth = run["memory"]["heapGrowthMB"]
    long_tasks = run["longTasks"]["count"]
    gpu_passes = run.get("gpuByPassMs") or {}
    render_gpu = gpu_passes.get("RenderPass", {}).get("mean", 0.0)
    post_gpu = (
        gpu_passes.get("PainterlyPostPass", {}).get("mean", 0.0)
        + gpu_passes.get("UnrealBloomPass", {}).get("mean", 0.0)
        + gpu_passes.get("SMAAPass", {}).get("mean", 0.0)
    )
    if frame_max > 50.0 and (long_tasks > 0 or run["cpuBySystemMs"].get("undergrowth", {}).get("max", 0.0) > 15.0):
        return "STUTTER + CPU (tile rebuild / long task spike)"
    if heap_growth > 25.0 or run["memory"].get("gcPauseDrops", 0) > 4:
        return "MEMORY / GC"
    if cpu_p95 > max(6.0, frame_p95 * 0.55):
        return "CPU (fixed physics / terrain queries / scene traversal)"
    if post_gpu > render_gpu and post_gpu > 4.0:
        return "FILL / BANDWIDTH (fullscreen post passes: Kuwahara/Bloom/SMAA)"
    if run["renderStats"]["triangles"] > 4_000_000:
        return "VERTEX + FILL (high triangle count + shadow/overdraw)"
    return "FILL / CPU BALANCED"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:5175/")
    ap.add_argument("--port", type=int, default=5175)
    ap.add_argument("--hardware", action="store_true", help="Launch non-headless Chrome/Chromium with real GPU & vsync disabled")
    ap.add_argument("--smoke", action="store_true", help="Short software WebGL verification (5 frames, 2 runs, 2 routes)")
    ap.add_argument("--routes", default="")
    ap.add_argument("--frames", type=int, default=180)
    ap.add_argument("--warmups", type=int, default=20)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--seed", type=int, default=1337)
    ap.add_argument("--quality", default="high", choices=["low", "medium", "high", "ultra"])
    ap.add_argument("--out", default="bench-results/baseline.json")
    args = ap.parse_args()

    if args.smoke:
        routes = ["spawn", "max_speed_streaming"]
        frames = 3
        warmups = 1
        runs_count = 2
    else:
        routes = [r.strip() for r in args.routes.split(",") if r.strip()] if args.routes else ALL_ROUTES
        frames = args.frames
        warmups = args.warmups
        runs_count = args.runs

    server_proc = ensure_server(args.url, args.port)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    launch_args = ["--window-size=1280,720"]
    headless = not args.hardware
    if args.hardware:
        # Disable vsync/frame limit on real GPU so sub-16.6ms & p95 frame headroom can be measured cleanly
        launch_args.extend(["--disable-gpu-vsync", "--disable-frame-rate-limit"])
    else:
        launch_args.extend(
            ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--enable-unsafe-swiftshader"]
        )

    final_report: dict[str, Any] = {
        "schemaVersion": 1,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "mode": "hardware" if args.hardware else "software_smoke",
        "config": {
            "routes": routes,
            "frames": frames,
            "warmups": warmups,
            "runs": runs_count,
            "seed": args.seed,
            "quality": args.quality,
            "viewport": "1280x720",
        },
        "environment": {},
        "loadTimeMs": [],
        "routes": {},
        "skippedRoutes": SKIPPED_ROUTES,
    }

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=headless, args=launch_args)
            context = browser.new_context(viewport={"width": 1280, "height": 720})
            page = context.new_page()

            sep = "&" if "?" in args.url else "?"
            bench_url = f"{args.url}{sep}autostart=1&bench=1&seed={args.seed}&quality={args.quality}"
            t0 = time.perf_counter()
            page.goto(bench_url, wait_until="domcontentloaded", timeout=90000)
            page.wait_for_function("() => Boolean(window.__verdantiaBench?.ready)", timeout=90000)
            load_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            env_info = page.evaluate("() => window.__verdantiaBench.getEnvironment()")
            final_report["environment"] = env_info
            final_report["loadTimeMs"].append(env_info.get("engineLoadMs", load_ms))

            for route in routes:
                route_runs: list[dict[str, Any]] = []
                for run_idx in range(runs_count):
                    res = page.evaluate(
                        """async (opts) => await window.__verdantiaBench.runRoute(opts)""",
                        {"route": route, "frames": frames, "warmups": warmups, "seed": args.seed, "runIndex": run_idx},
                    )
                    route_runs.append(res)

                final_report["routes"][route] = {
                    "runs": route_runs,
                    "noiseSummary": summarize_noise(route_runs),
                    "bottleneck": classify_bottleneck(route_runs[0], bool(env_info.get("isSoftwareGl", True))),
                }

            browser.close()
    finally:
        if server_proc is not None:
            server_proc.terminate()

    out_path.write_text(json.dumps(final_report, indent=2), encoding="utf-8")
    print(f"Benchmark JSON written to {out_path}")
    for r, data in final_report["routes"].items():
        ns = data["noiseSummary"]
        print(
            f"  [{r}] p50={ns['frameP50'].get('median')}ms | p95={ns['frameP95'].get('median')}ms "
            f"(noise {ns['frameP95'].get('noisePct')}%) | max={ns['frameMax'].get('max')}ms | "
            f"CPU p95={ns['cpuP95'].get('median')}ms | draws={data['runs'][0]['renderStats']['drawCalls']} | "
            f"tris={data['runs'][0]['renderStats']['triangles']:,} | {data['bottleneck']}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
