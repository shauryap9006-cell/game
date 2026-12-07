"""
CPU Offline Texture Baker for Verdantia Water & Waterfall Overhaul.
Generates seamless, tileable, linear-data PNG maps using deterministic math:
1. public/textures/water/river_flow_sdf.png (512x512 RGBA):
   - R, G: 2D unit-ish flow velocity (vx*0.5+0.5, vz*0.5+0.5) aligned to stream spline,
           waterfall plunge push, lake gyre, and potential-flow obstacle deflection.
   - B: Flow speed scalar (0..1 -> 0..2.2 m/s equivalent).
   - A: Bank/obstacle proximity distance field (0 at rock/bank, 1 open deep water).
2. public/textures/water/water_normal_a.png (512x512 RGB): seamless wind-driven capillary + medium wave normals.
3. public/textures/water/water_normal_b.png (512x512 RGB): seamless counter-phase high-detail ripple normals.
4. public/textures/water/waterfall_streaks.png (512x512 RGBA): periodic vertical turbulent sheets & edge breakup.
5. public/textures/vfx/mist_atlas.png (512x512 RGBA): 4x4 animated soft mist/spray sprite atlas.
"""
from pathlib import Path
import math
import numpy as np
from PIL import Image

OUT_WATER = Path("public/textures/water")
OUT_VFX = Path("public/textures/vfx")
OUT_WATER.mkdir(parents=True, exist_ok=True)
OUT_VFX.mkdir(parents=True, exist_ok=True)

# Exact world box mirrored in water.glsl.ts & water.ts (flipY = false)
FLOW_X_MIN, FLOW_X_MAX = -20.0, 310.0  # width = 330m
FLOW_Z_MIN, FLOW_Z_MAX = -45.0, 325.0  # depth = 370m


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def stream_center_x(z):
    base = 42.0 + np.sin(z * 0.036 + 0.6) * 14.0 + np.cos(z * 0.018) * 6.0
    south_bend = smoothstep(38.0, 165.0, z) * 172.0
    return base + south_bend


def stream_tangent(z):
    eps = 0.25
    dx = (stream_center_x(z + eps) - stream_center_x(z - eps)) / (2.0 * eps)
    dz = np.ones_like(dx)
    inv = 1.0 / np.hypot(dx, dz)
    return dx * inv, dz * inv


def bake_river_flow_sdf(size=512):
    ix = np.arange(size, dtype=np.float64) + 0.5
    iy = np.arange(size, dtype=np.float64) + 0.5
    gx, gy = np.meshgrid(ix, iy)
    wx = FLOW_X_MIN + (gx / size) * (FLOW_X_MAX - FLOW_X_MIN)
    wz = FLOW_Z_MIN + (gy / size) * (FLOW_Z_MAX - FLOW_Z_MIN)

    # Base downstream tangent along stream spline
    tx, tz = stream_tangent(wz)

    # Water carving depth weights mirrored from src/utils/noise.ts
    cx = stream_center_x(wz)
    d_stream = np.abs(wx - cx)
    pond_dist = np.hypot((wx - 40.0) * 0.92, (wz + 18.0) * 1.05)
    plunge_dist = np.hypot(wx - 47.4, wz + 22.6)
    lake_dist = np.hypot((wx - 228.0) * 0.85, (wz - 145.0) * 1.05)
    sakura_dist = np.hypot(wx - 256.0, wz - 145.0)

    stream_mask = 1.0 - smoothstep(3.2, 11.5, d_stream)
    pond_mask = 1.0 - smoothstep(7.5, 17.5, pond_dist)
    plunge_mask = 1.0 - smoothstep(3.8, 7.6, plunge_dist)
    lake_mask = (1.0 - smoothstep(34.0, 58.0, lake_dist)) * smoothstep(14.0, 24.0, sakura_dist)
    north_cut = smoothstep(-34.0, -22.0, wz)
    south_cut = 1.0 - smoothstep(295.0, 360.0, wz)
    water_carve = np.maximum.reduce([stream_mask * north_cut * south_cut, pond_mask, plunge_mask, lake_mask])

    # Plunge radial push away from waterfall rock wall (49.5, -24.6) -> SW/S into pond & stream
    px = wx - 49.5
    pz = wz + 24.6
    p_len = np.maximum(0.5, np.hypot(px, pz))
    plunge_vx, plunge_vz = px / p_len, pz / p_len
    plunge_blend = 1.0 - smoothstep(2.0, 14.0, np.hypot(wx - 47.4, wz + 22.6))

    # Gentle Mirror Lake clockwise circulation around Sakura Island (256, 145)
    lx = wx - 246.0
    lz = wz - 145.0
    l_len = np.maximum(1.0, np.hypot(lx, lz))
    lake_gx, lake_gz = -lz / l_len, lx / l_len
    lake_blend = smoothstep(50.0, 120.0, wz) * lake_mask * 0.65

    vx = tx * (1.0 - plunge_blend) + plunge_vx * plunge_blend
    vz = tz * (1.0 - plunge_blend) + plunge_vz * plunge_blend
    vx = vx * (1.0 - lake_blend) + lake_gx * lake_blend
    vz = vz * (1.0 - lake_blend) + lake_gz * lake_blend

    # Normalize flow before speed scaling
    v_len = np.maximum(1e-5, np.hypot(vx, vz))
    vx /= v_len
    vz /= v_len

    # Speed modulation: fast in plunge & narrow channel center, slower in lakes and sluggish banks
    center_fast = 0.52 + 0.28 * smoothstep(9.0, 1.5, d_stream)
    plunge_boost = 0.48 * plunge_blend
    pond_slow = 0.25 * (1.0 - smoothstep(10.0, 35.0, pond_dist))
    lake_slow = 0.34 * lake_mask
    speed = np.clip(center_fast + plunge_boost - pond_slow - lake_slow, 0.14, 1.15)

    # Obstacles: stepping stones, Sakura stones, bridge ends, pier pilings, waterfall rocks, Sakura island, rowboat
    obstacles = []
    stone_cx = float(stream_center_x(14.0))
    for s in range(-3, 4):
        obstacles.append((stone_cx + s * 2.05, 14.0 + math.sin(s * 1.1) * 0.85, 1.12))
    for i in range(9):
        obstacles.append((207.8 + i * 4.05, 145.0 + math.sin(i * 0.95) * 0.9, 1.28))
    bridge_cx = float(stream_center_x(2.0))
    obstacles.append((bridge_cx - 6.0, 2.0 - 1.5, 0.9))
    obstacles.append((bridge_cx - 6.0, 2.0 + 1.5, 0.9))
    obstacles.append((bridge_cx + 6.0, 2.0 - 1.5, 0.9))
    obstacles.append((bridge_cx + 6.0, 2.0 + 1.5, 0.9))
    for px_i in range(0, 24, 6):
        px_v = 180.0 + (px_i / 23.0) * 26.0
        obstacles.append((px_v, 145.0 - 1.7, 0.45))
        obstacles.append((px_v, 145.0 + 1.7, 0.45))
    obstacles.append((199.0, 150.2, 1.65))  # rowboat
    obstacles.append((256.0, 145.0, 13.5))  # Sakura island
    # Flanking plunge cliff boulders
    for rx, rz, rr in [(43.8, -25.6, 2.2), (50.8, -18.7, 2.1), (45.1, -28.1, 2.6), (52.5, -19.6, 2.3)]:
        obstacles.append((rx, rz, rr))

    min_obs_dist = np.full_like(wx, 12.0)
    for ox, oz, orad in obstacles:
        dx = wx - ox
        dz = wz - oz
        dist = np.hypot(dx, dz) - orad
        min_obs_dist = np.minimum(min_obs_dist, dist)

        # Potential-flow dipole + wake deflection around circular obstacle
        influence = 1.0 - smoothstep(0.0, 2.6, np.maximum(0.0, dist))
        r_safe = np.maximum(0.3, np.hypot(dx, dz))
        rx_n, rz_n = dx / r_safe, dz / r_safe
        dot_vr = vx * rx_n + vz * rz_n
        # Subtract normal inward component strongly on approaching side -> streamlines wrap smoothly!
        vx_wrap = vx - rx_n * dot_vr * 1.15
        vz_wrap = vz - rz_n * dot_vr * 1.15
        w_len = np.maximum(1e-4, np.hypot(vx_wrap, vz_wrap))
        vx_wrap /= w_len
        vz_wrap /= w_len
        vx = vx * (1.0 - influence * 0.85) + vx_wrap * (influence * 0.85)
        vz = vz * (1.0 - influence * 0.85) + vz_wrap * (influence * 0.85)
        # Eddies slightly speed up sideways flow along stone edges and add local wake turbulence
        speed = np.maximum(speed, np.clip(speed * (1.0 + influence * 0.25), 0.14, 1.18))

    v_len2 = np.maximum(1e-5, np.hypot(vx, vz))
    vx /= v_len2
    vz /= v_len2

    # Bank + obstacle signed clearance in [1/255..1] so browsers never discard RGB at alpha=0
    obs_clear = smoothstep(-0.25, 2.4, min_obs_dist)
    bank_clear = smoothstep(0.04, 0.72, water_carve)
    sdf = np.clip(np.minimum(obs_clear, bank_clear), 0.0, 1.0)

    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    rgba[..., 0] = np.clip((vx * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 1] = np.clip((vz * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 2] = np.clip(speed * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(sdf * 254.0 + 1.0 + 0.5, 1, 255).astype(np.uint8)
    Image.fromarray(rgba, "RGBA").save(OUT_WATER / "river_flow_sdf.png")
    print(f"Baked river_flow_sdf.png ({size}x{size})")


def periodic_spectral_height(size, seed, wave_spectrum):
    """Sums strictly integer-frequency Gerstner trochoidal/sine harmonics -> 100% seamless tiling."""
    rng = np.random.default_rng(seed)
    u = np.arange(size, dtype=np.float64) / size
    v = np.arange(size, dtype=np.float64) / size
    uu, vv = np.meshgrid(u, v)
    dh_du = np.zeros_like(uu)
    dh_dv = np.zeros_like(uu)
    for freq_min, freq_max, count, amp, dir_bias in wave_spectrum:
        for _ in range(count):
            ang = rng.normal(dir_bias, 0.72) if dir_bias is not None else rng.uniform(0, 2 * math.pi)
            r = rng.uniform(freq_min, freq_max)
            fx = round(math.cos(ang) * r)
            fz = round(math.sin(ang) * r)
            if fx == 0 and fz == 0:
                fx = freq_min
            phase = rng.uniform(0, 2 * math.pi)
            freq_mag = math.hypot(fx, fz)
            # Sharpen wave crests gently using trochoidal skew approximation
            arg = 2.0 * math.pi * (fx * uu + fz * vv) + phase
            c = np.cos(arg)
            s = np.sin(arg)
            weight = (amp / max(1.0, freq_mag ** 0.75)) * (1.0 + 0.28 * s)
            dh_du += 2.0 * math.pi * fx * weight * c
            dh_dv += 2.0 * math.pi * fz * weight * c
    return dh_du, dh_dv


def bake_water_normal(path: Path, size=512, seed=101, strength=0.055, dir_bias=1.57):
    spectrum = [
        (2, 5, 16, 1.0, dir_bias),      # broad swells along current
        (6, 14, 28, 0.52, dir_bias),    # medium breeze waves
        (15, 32, 36, 0.24, None),       # isotropic fine capillary ripples
    ]
    dh_du, dh_dv = periodic_spectral_height(size, seed, spectrum)
    nx = -dh_du * strength
    ny = -dh_dv * strength
    nz = np.ones_like(nx)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv
    ny *= inv
    nz *= inv
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    rgb[..., 0] = np.clip((nx * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    rgb[..., 1] = np.clip((ny * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    rgb[..., 2] = np.clip((nz * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(rgb, "RGB").save(path)
    print(f"Baked {path.name} ({size}x{size})")


def periodic_fbm_grid(size, seed, octaves):
    """Seamless value/spectral noise in [0, 1] by integer-harmonic FFT synthesis."""
    rng = np.random.default_rng(seed)
    spec = np.zeros((size, size), dtype=np.complex128)
    ky = np.fft.fftfreq(size) * size
    kx = np.fft.fftfreq(size) * size
    kxx, kyy = np.meshgrid(kx, ky)
    kr = np.hypot(kxx, kyy)
    # Power-law 1/f^beta noise stretched more horizontally or isotropically per call
    amp = np.divide(1.0, np.maximum(kr, 1.0) ** octaves, where=kr > 0.5, out=np.zeros_like(kr))
    phase = rng.uniform(0, 2 * math.pi, size=(size, size))
    spec = amp * np.exp(1j * phase)
    field = np.fft.ifft2(spec).real
    field = (field - field.min()) / max(1e-9, field.max() - field.min())
    return field


def bake_waterfall_streaks(size=512):
    """Generates tileable vertical falling water filaments (R), coarse churn (G), fine spray mask (B)."""
    rng = np.random.default_rng(771)

    # Anisotropic FFT stretched along v (long vertical water filaments)
    ky = np.fft.fftfreq(size) * size
    kx = np.fft.fftfreq(size) * size
    kxx, kyy = np.meshgrid(kx, ky)
    kr_fil = np.hypot(kxx * 0.35, kyy * 2.4)  # long vertically -> compressed kx vs wide ky
    mask_fil = (kr_fil > 1.0) & (np.hypot(kxx, kyy) < 96)
    amp_fil = np.divide(1.0, np.maximum(kr_fil, 1.0) ** 1.35, where=mask_fil, out=np.zeros_like(kr_fil))
    f_fil = np.fft.ifft2(amp_fil * np.exp(1j * rng.uniform(0, 2 * math.pi, (size, size)))).real
    f_fil = (f_fil - f_fil.min()) / max(1e-9, f_fil.max() - f_fil.min())
    f_fil = np.clip((f_fil - 0.32) / 0.55, 0.0, 1.0) ** 1.15

    kr_foam = np.hypot(kxx * 0.7, kyy * 1.4)
    amp_foam = np.divide(1.0, np.maximum(kr_foam, 1.0) ** 1.55, where=kr_foam > 1.0, out=np.zeros_like(kr_foam))
    f_foam = np.fft.ifft2(amp_foam * np.exp(1j * rng.uniform(0, 2 * math.pi, (size, size)))).real
    f_foam = (f_foam - f_foam.min()) / max(1e-9, f_foam.max() - f_foam.min())

    f_fine = periodic_fbm_grid(size, 913, 1.15)
    alpha = np.clip(0.38 + 0.62 * np.maximum(f_fil, f_foam * 0.8), 0.0, 1.0)

    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    rgba[..., 0] = (f_fil * 255.0).astype(np.uint8)
    rgba[..., 1] = (f_foam * 255.0).astype(np.uint8)
    rgba[..., 2] = (f_fine * 255.0).astype(np.uint8)
    rgba[..., 3] = (alpha * 255.0).astype(np.uint8)
    Image.fromarray(rgba, "RGBA").save(OUT_WATER / "waterfall_streaks.png")
    print(f"Baked waterfall_streaks.png ({size}x{size})")


def bake_mist_atlas(size=512, grid=4):
    """Generates a soft wispy 4x4 animated mist & spray puff sprite atlas (non-blurry cloud wisps)."""
    cell = size // grid
    atlas = np.zeros((size, size, 4), dtype=np.uint8)
    base_noise = periodic_fbm_grid(cell, 555, 1.55)
    detail_noise = periodic_fbm_grid(cell, 777, 1.15)

    for gy_i in range(grid):
        for gx_i in range(grid):
            idx = gy_i * grid + gx_i
            ang = idx * 0.71
            ox = int((idx * 23) % cell)
            oy = int((idx * 41) % cell)
            n1 = np.roll(np.roll(base_noise, ox, axis=1), oy, axis=0)
            n2 = np.roll(np.roll(detail_noise, -ox * 2, axis=1), oy, axis=0)

            y = (np.arange(cell, dtype=np.float64) + 0.5) / cell * 2.0 - 1.0
            x = (np.arange(cell, dtype=np.float64) + 0.5) / cell * 2.0 - 1.0
            xx, yy = np.meshgrid(x, y)
            # Anisotropic wispy distortion
            rx = xx * math.cos(ang) - yy * math.sin(ang)
            ry = xx * math.sin(ang) + yy * math.cos(ang)
            r = np.hypot(rx * (1.0 + 0.25 * (n1 - 0.5)), ry * (1.08 + 0.25 * (n2 - 0.5)))
            radial = np.clip(1.0 - r, 0.0, 1.0) ** 1.65
            wisps = np.clip(n1 * 0.65 + n2 * 0.45 - 0.22, 0.0, 1.0)
            alpha = np.clip(radial * (0.35 + 1.15 * wisps), 0.0, 1.0)

            lum = np.clip(225 + 30 * (n1 - 0.3), 180, 255).astype(np.uint8)
            y0, x0 = gy_i * cell, gx_i * cell
            atlas[y0:y0 + cell, x0:x0 + cell, 0] = lum
            atlas[y0:y0 + cell, x0:x0 + cell, 1] = np.clip(lum + 4, 0, 255).astype(np.uint8)
            atlas[y0:y0 + cell, x0:x0 + cell, 2] = 255
            atlas[y0:y0 + cell, x0:x0 + cell, 3] = (alpha * 255.0).astype(np.uint8)

    Image.fromarray(atlas, "RGBA").save(OUT_VFX / "mist_atlas.png")
    print(f"Baked mist_atlas.png ({size}x{size}, {grid}x{grid} frames)")


if __name__ == "__main__":
    bake_river_flow_sdf(512)
    bake_water_normal(OUT_WATER / "water_normal_a.png", 512, seed=101, strength=0.019, dir_bias=1.57)
    bake_water_normal(OUT_WATER / "water_normal_b.png", 512, seed=202, strength=0.016, dir_bias=0.78)
    bake_waterfall_streaks(512)
    bake_mist_atlas(512, 4)
