/**
 * Centralized Phase 4 performance optimization feature flags.
 * Every optimization commit adds one independent boolean flag below.
 *
 * URL overrides (checked safely for both browser and headless Node tests):
 * - `?perfBaseline=1` -> disables all optimization flags for A/B baseline runs.
 * - `?<flagName>=0|1` -> overrides an individual flag at boot.
 */
export interface PerfFlags {
  opt_height_spatial_worker: boolean;
  opt_draw_batching_culling: boolean;
  opt_baked_brush_derivatives: boolean;
  opt_shadow_cull_cache: boolean;
  opt_meshopt_foliage_lods: boolean;
  opt_framegraph_post: boolean;
  opt_dirty_uploads_anim_warmup: boolean;
  opt_ktx2_asset_cache: boolean;
  opt_governor_ui_audio: boolean;
}

const DEFAULT_FLAGS: PerfFlags = {
  opt_height_spatial_worker: false,
  opt_draw_batching_culling: false,
  opt_baked_brush_derivatives: false,
  opt_shadow_cull_cache: false,
  opt_meshopt_foliage_lods: false,
  opt_framegraph_post: false,
  opt_dirty_uploads_anim_warmup: false,
  opt_ktx2_asset_cache: false,
  opt_governor_ui_audio: false,
};

function resolveFlags(): PerfFlags {
  const flags: PerfFlags = { ...DEFAULT_FLAGS };
  if (typeof window === 'undefined' || !window.location?.search) {
    return flags;
  }
  const params = new URLSearchParams(window.location.search);
  if (params.get('perfBaseline') === '1') {
    for (const k of Object.keys(flags) as Array<keyof PerfFlags>) {
      flags[k] = false;
    }
    return flags;
  }
  for (const k of Object.keys(flags) as Array<keyof PerfFlags>) {
    const raw = params.get(k);
    if (raw === '0' || raw === 'false') flags[k] = false;
    else if (raw === '1' || raw === 'true') flags[k] = true;
  }
  return flags;
}

export const PERF_FLAGS: PerfFlags = resolveFlags();
