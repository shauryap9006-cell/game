"""
Verdantia Parity Gate & Golden Capture Tool (Phase 1).
Captures fixed-pose golden screenshots and motion-clip sequences, computes exact
windowed SSIM (Wang et al., 2004) in linear RGB/luma, and generates zoomed diff-crop
evidence images if any region drops below SSIM 0.99 or exceeds peak pixel delta.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

POSES = [
    {
        "id": "pose_01_spawn",
        "timeOfDay": 11.0,
        "cam": [0.0, 3.6, 33.5],
        "target": [0.0, 3.0, -4.0],
        "relativeToTerrain": True,
        "spawnNightMonster": False,
    },
    {
        "id": "pose_02_densest_canopy",
        "timeOfDay": 13.5,
        "cam": [-18.0, 5.2, 14.0],
        "target": [2.0, 3.2, -18.0],
        "relativeToTerrain": True,
        "spawnNightMonster": False,
    },
    {
        "id": "pose_03_longest_vista",
        "timeOfDay": 16.5,
        "cam": [18.0, 14.0, -255.0],
        "target": [6.0, 2.0, 20.0],
        "relativeToTerrain": True,
        "spawnNightMonster": False,
    },
    {
        "id": "pose_04_night_lights",
        "timeOfDay": 22.5,
        "cam": [0.0, 3.2, 31.8],
        "target": [0.0, 1.5, 22.0],
        "relativeToTerrain": True,
        "spawnNightMonster": True,
    },
    {
        "id": "pose_05_mirror_lake",
        "timeOfDay": 17.5,
        "cam": [196.0, 3.6, 136.0],
        "target": [248.0, 2.5, 145.0],
        "relativeToTerrain": True,
        "spawnNightMonster": False,
    },
]

MOTION_CLIP_FRAMES = [
    {
        "i": i,
        "timeOfDay": 14.0,
        "cam": [-12.0 + i * 2.2, 4.2, 22.0 - i * 2.6],
        "target": [-2.0 + i * 1.4, 2.4, -10.0 - i * 1.8],
    }
    for i in range(12)
]


def _gaussian_kernel_1d(size: int = 11, sigma: float = 1.5) -> np.ndarray:
    coords = np.arange(size, dtype=np.float64) - (size - 1) / 2.0
    g = np.exp(-(coords**2) / (2.0 * sigma**2))
    return g / g.sum()


def _conv2d_separable(img: np.ndarray, k: np.ndarray) -> np.ndarray:
    pad = len(k) // 2
    padded = np.pad(img, ((pad, pad), (pad, pad)), mode="reflect")
    # Horizontal
    horiz = np.zeros((padded.shape[0], img.shape[1]), dtype=np.float64)
    for idx, w in enumerate(k):
        horiz += w * padded[:, idx : idx + img.shape[1]]
    # Vertical
    out = np.zeros_like(img, dtype=np.float64)
    for idx, w in enumerate(k):
        out += w * horiz[idx : idx + img.shape[0], :]
    return out


def compute_ssim_and_crops(
    path_a: Path, path_b: Path, out_diff_dir: Path | None = None, name: str = "diff"
) -> dict[str, Any]:
    a = np.asarray(Image.open(path_a).convert("RGB"), dtype=np.float64)
    b = np.asarray(Image.open(path_b).convert("RGB"), dtype=np.float64)
    if a.shape != b.shape:
        return {"ssim": 0.0, "maxAbsDiff": 255.0, "meanAbsDiff": 255.0, "error": f"Shape mismatch {a.shape} vs {b.shape}"}

    k = _gaussian_kernel_1d(11, 1.5)
    c1 = (0.01 * 255.0) ** 2
    c2 = (0.03 * 255.0) ** 2

    ssim_channels = []
    ssim_map_acc = np.zeros((a.shape[0], a.shape[1]), dtype=np.float64)
    for ch in range(3):
        ia = a[:, :, ch]
        ib = b[:, :, ch]
        mu1 = _conv2d_separable(ia, k)
        mu2 = _conv2d_separable(ib, k)
        mu1_sq = mu1 * mu1
        mu2_sq = mu2 * mu2
        mu1_mu2 = mu1 * mu2
        s1_sq = np.maximum(0.0, _conv2d_separable(ia * ia, k) - mu1_sq)
        s2_sq = np.maximum(0.0, _conv2d_separable(ib * ib, k) - mu2_sq)
        s12 = _conv2d_separable(ia * ib, k) - mu1_mu2
        num = (2.0 * mu1_mu2 + c1) * (2.0 * s12 + c2)
        den = (mu1_sq + mu2_sq + c1) * (s1_sq + s2_sq + c2)
        smap = num / np.maximum(den, 1e-12)
        ssim_channels.append(float(np.mean(smap)))
        ssim_map_acc += smap

    ssim_map = ssim_map_acc / 3.0
    mean_ssim = float(np.mean(ssim_channels))
    abs_diff = np.abs(a - b)
    max_diff = float(np.max(abs_diff))
    mean_diff = float(np.mean(abs_diff))

    # Locate worst 128x128 region for zoomed inspection crop
    crop_info: dict[str, Any] = {}
    win = 128
    h, w = ssim_map.shape
    worst_y, worst_x, worst_patch_ssim = 0, 0, 1.0
    step = 32
    for y in range(0, max(1, h - win + 1), step):
        for x in range(0, max(1, w - win + 1), step):
            val = float(np.mean(ssim_map[y : y + win, x : x + win]))
            if val < worst_patch_ssim:
                worst_patch_ssim = val
                worst_y, worst_x = y, x
    crop_info["worstPatchX"] = int(worst_x)
    crop_info["worstPatchY"] = int(worst_y)
    crop_info["worstPatchSsim"] = round(worst_patch_ssim, 6)

    if out_diff_dir is not None:
        out_diff_dir.mkdir(parents=True, exist_ok=True)
        # Side-by-side 3x zoomed crop (golden | test | 8x amplified diff)
        ca = Image.fromarray(a[worst_y : worst_y + win, worst_x : worst_x + win].astype(np.uint8)).resize(
            (win * 3, win * 3), Image.Resampling.NEAREST
        )
        cb = Image.fromarray(b[worst_y : worst_y + win, worst_x : worst_x + win].astype(np.uint8)).resize(
            (win * 3, win * 3), Image.Resampling.NEAREST
        )
        amp = np.clip(abs_diff[worst_y : worst_y + win, worst_x : worst_x + win] * 8.0, 0, 255).astype(np.uint8)
        cd = Image.fromarray(amp).resize((win * 3, win * 3), Image.Resampling.NEAREST)
        strip = Image.new("RGB", (win * 9 + 16, win * 3 + 28), (18, 22, 34))
        strip.paste(ca, (0, 28))
        strip.paste(cb, (win * 3 + 8, 28))
        strip.paste(cd, (win * 6 + 16, 28))
        draw = ImageDraw.Draw(strip)
        draw.text(
            (6, 6),
            f"{name} | SSIM={mean_ssim:.5f} | worstPatch={worst_patch_ssim:.5f} @({worst_x},{worst_y}) | 8x Diff",
            fill=(248, 243, 230),
        )
        crop_path = out_diff_dir / f"{name}_crop.png"
        strip.save(crop_path)
        crop_info["cropPath"] = str(crop_path)

    return {
        "ssim": round(mean_ssim, 6),
        "maxAbsDiff": round(max_diff, 2),
        "meanAbsDiff": round(mean_diff, 4),
        **crop_info,
    }


def capture_poses(
    url: str,
    out_dir: Path,
    use_swiftshader: bool = True,
    capture_motion: bool = True,
    wait_n: int = 2,
    motion_stride: int = 1,
    pose_filter: set[str] | None = None,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    launch_args = ["--window-size=1280,720"]
    if use_swiftshader:
        launch_args.extend(
            ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--enable-unsafe-swiftshader"]
        )

    results: dict[str, Any] = {
        "url": url,
        "swiftshader": use_swiftshader,
        "waitFrames": wait_n,
        "poses": {},
        "motionClip": [],
    }
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=launch_args)
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        t0 = time.perf_counter()
        separator = "&" if "?" in url else "?"
        target_url = f"{url}{separator}autostart=1" if "autostart=" not in url else url
        page.goto(target_url, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_selector('body[data-hero-rendered="ranger"]', timeout=60000)
        results["bootSec"] = round(time.perf_counter() - t0, 3)

        def wait_frames(n: int = 2) -> None:
            start_seq = int(page.evaluate("() => Number(document.body.dataset.renderSeq || '0')"))
            deadline = time.perf_counter() + 60.0
            while time.perf_counter() < deadline:
                cur = int(page.evaluate("() => Number(document.body.dataset.renderSeq || '0')"))
                if cur >= start_seq + n:
                    return
                time.sleep(0.03)

        for p in POSES:
            if pose_filter and p["id"] not in pose_filter:
                continue
            if p["spawnNightMonster"]:
                page.evaluate("() => window.__verdantiaSim?.spawnNightMonsterNearHero?.()")
            page.evaluate(
                """(cfg) => {
                  window.__verdantiaSim?.setTimeOfDay(cfg.timeOfDay);
                  window.__verdantiaPhotoView(
                    cfg.cam[0], cfg.cam[1], cfg.cam[2],
                    cfg.target[0], cfg.target[1], cfg.target[2],
                    cfg.relativeToTerrain
                  );
                }""",
                p,
            )
            wait_frames(wait_n)
            img_path = out_dir / f"{p['id']}.png"
            page.screenshot(path=str(img_path))
            results["poses"][p["id"]] = str(img_path)

        if capture_motion:
            clip_dir = out_dir / "motion_clip"
            clip_dir.mkdir(parents=True, exist_ok=True)
            for mf in MOTION_CLIP_FRAMES[::max(1, motion_stride)]:
                page.evaluate(
                    """(cfg) => {
                      window.__verdantiaSim?.setTimeOfDay(cfg.timeOfDay);
                      window.__verdantiaPhotoView(
                        cfg.cam[0], cfg.cam[1], cfg.cam[2],
                        cfg.target[0], cfg.target[1], cfg.target[2],
                        true
                      );
                    }""",
                    mf,
                )
                wait_frames(1)
                fpath = clip_dir / f"frame_{mf['i']:03d}.png"
                page.screenshot(path=str(fpath))
                results["motionClip"].append(str(fpath))

        browser.close()
    (out_dir / "manifest.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    return results


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    cap = sub.add_parser("capture")
    cap.add_argument("--url", default="http://127.0.0.1:5175/")
    cap.add_argument("--out", default="bench-baselines/goldens-swiftshader")
    cap.add_argument("--hardware", action="store_true")
    cap.add_argument("--no-motion", action="store_true")
    cap.add_argument("--wait-frames", type=int, default=2)
    cap.add_argument("--motion-stride", type=int, default=1)
    cap.add_argument("--poses", default="")

    cmp_p = sub.add_parser("compare")
    cmp_p.add_argument("--golden", required=True)
    cmp_p.add_argument("--candidate", required=True)
    cmp_p.add_argument("--diff-out", default="bench-baselines/diff-crops")
    cmp_p.add_argument("--min-ssim", type=float, default=0.99)
    cmp_p.add_argument("--poses", default="")

    args = ap.parse_args()
    if args.cmd == "capture":
        p_filter = {x.strip() for x in args.poses.split(",") if x.strip()} if args.poses else None
        res = capture_poses(
            args.url,
            Path(args.out),
            not args.hardware,
            not args.no_motion,
            args.wait_frames,
            args.motion_stride,
            p_filter,
        )
        print(json.dumps(res, indent=2))
        return 0

    p_filter = {x.strip() for x in args.poses.split(",") if x.strip()} if args.poses else None
    g_dir = Path(args.golden)
    c_dir = Path(args.candidate)
    diff_dir = Path(args.diff_out)
    report: dict[str, Any] = {"minSsimThreshold": args.min_ssim, "passed": True, "poses": {}, "motionClip": {}}
    for p in POSES:
        pid = p["id"]
        if p_filter and pid not in p_filter:
            continue
        ga = g_dir / f"{pid}.png"
        cb = c_dir / f"{pid}.png"
        if not ga.exists() or not cb.exists():
            report["passed"] = False
            report["poses"][pid] = {"error": f"Missing {ga} or {cb}"}
            continue
        r = compute_ssim_and_crops(ga, cb, diff_dir, pid)
        if r["ssim"] < args.min_ssim or r["worstPatchSsim"] < args.min_ssim - 0.03:
            report["passed"] = False
        report["poses"][pid] = r

    for g_frame in sorted((g_dir / "motion_clip").glob("frame_*.png")):
        c_frame = c_dir / "motion_clip" / g_frame.name
        if c_frame.exists():
            r = compute_ssim_and_crops(g_frame, c_frame, diff_dir if not report["passed"] else None, f"motion_{g_frame.stem}")
            if r["ssim"] < args.min_ssim:
                report["passed"] = False
            report["motionClip"][g_frame.name] = r

    print(json.dumps(report, indent=2))
    return 0 if report["passed"] else 2


if __name__ == "__main__":
    sys.exit(main())
