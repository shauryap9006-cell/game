# Verdantia — The Living Painted Forest

A third-person 3D browser exploration game built with **Three.js**, **TypeScript**, **Vite**, custom **GLSL oil-impasto & cel-shading shaders**, **Verlet cloth cape physics**, **`cannon-es` rigid-body props**, and **100% procedural Web Audio**. Every texture, tree, leaf, sound, and brush stroke is generated in code with zero external asset downloads.

---

## Install & Run

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
npm run preview
```

Run deterministic logic & physics unit tests:

```bash
npx --yes tsx --test src/utils/noise.test.ts src/characters/cape.test.ts src/physics/controller.test.ts
```

---

## Controls

| Action | Keyboard / Mouse | Gamepad | Touch |
| :--- | :--- | :--- | :--- |
| **Move** | `W A S D` or Arrow Keys | Left Stick | Left Virtual Joystick |
| **Look / Orbit** | Mouse (click canvas for Pointer Lock, or click-drag) | Right Stick | Right Drag Pad |
| **Zoom Camera** | Mouse Scroll Wheel | — | — |
| **Sprint** | Hold `Shift` | `RB` / Push Stick Far | Push Joystick Outer Ring |
| **Jump** | `Space` (with coyote time & jump buffer) | `A` | Jump Button |
| **Cape Glide** | Hold `Space` while falling in midair | Hold `A` in midair | Hold Jump in midair |
| **Crouch / Roll** | `C` or `Ctrl` (press while moving to roll) | `B` | — |
| **Shake Tree** | `E` near any tree (releases a shower of leaves) | `X` | Shake Button |
| **Photo Mode** | `P` (freeze time, free fly `WASD` + `Q/E`, save PNG) | — | Top-Right Camera Icon |
| **Mute Audio** | `M` | — | Top-Right Audio Icon |
| **Pause & Settings** | `Esc` | — | Top-Right Pause Icon |
| **Atelier Debug Panel** | `` ` `` (Backtick) toggles `lil-gui` | — | — |

---

## Painterly Art Pipeline

1. **Procedural Oil-Impasto & Gouache Atlases (`src/textures/brushAtlas.ts`)**
   - Generates seamless 512×512 Canvas2D brush-stroke height/pigment/ridge maps, palette-knife vertical bark smears, a 512×512 wet-gouache leaf-cluster dab alpha texture, and a cold-press cotton paper weave texture.
2. **Cel-Shaded Impasto World Shaders (`src/shaders/`)**
   - **4-Step Smooth Toon Ramp**: Soft-blended gouache light/shadow planes instead of harsh bands or flat PBR realism.
   - **Warm-Light / Cool-Shadow Temperature Shift**: Dynamic sun casts golden-amber key light while shadows are tinted luminous cerulean/indigo-violet rather than black.
   - **World-Space & Triplanar Brush Strokes**: Terrain slopes, tree bark, rocks, and landmarks sample impasto stroke maps along surface directions with per-stroke Monet hue/value jitter and raking sunlight ridge highlights.
   - **Clumped Canopy Foliage (`foliage.glsl.ts`)**: Thousands of 3-plane crossed brushstroke clusters use spherical canopy normals (`aCanopyNormal`) and core-to-tip depth gradients so crowns read as lush Studio Ghibli painted masses with backlit sun translucency.
   - **Inverted-Hull Cel Outlines**: Lyra and key focal props carry slightly wobbly hand-inked silhouettes (`createInkOutlineMaterial`) to keep the hero crisp against rich forest color.
   - **Living Paint Shimmer**: Very low-frequency UV noise gently shifts brush textures over time so the canvas breathes in sunlight.
3. **Full-Screen Painterly Post-Processing (`src/shaders/painterlyPost.glsl.ts` & `src/core/postprocess.ts`)**
   - `RenderPass` → gentle `UnrealBloomPass` → Custom `PainterlyPostShader` combining a **4-sector Kuwahara oil-paint filter**, **wobbly broken-line Sobel ink edges**, **watercolor bristle UV bleed**, **cotton paper grain multiply**, lifted indigo blacks, and a soft gallery vignette.
   - Software WebGL environments automatically render cleanly via direct surface shaders with `afterDraw()` fence pacing so the scene stays responsive everywhere.

---

## Architecture

```text
src/
├── audio/soundscape.ts      # Procedural Web Audio (wind, stream, birds, crickets, footsteps, music pad)
├── characters/
│   ├── capeSim.ts           # Pure Verlet 12x18 cloth simulation + body collision proxies
│   ├── cape.ts              # Double-sided painterly cloth mesh sync
│   └── hero.ts              # Hierarchical procedural hero (Lyra) & distance-synced animations
├── core/
│   ├── camera.ts            # Collision-aware orbit camera, title flyover & Photo Mode free-fly
│   ├── input.ts             # Keyboard, pointer-lock/drag mouse, Gamepad & Touch input hub
│   ├── postprocess.ts       # EffectComposer + Bloom + Kuwahara Painterly ShaderPass
│   ├── types.ts             # Shared state & settings contracts
│   └── wind.ts              # Global coherent wind vector & spatial gust turbulence
├── engine/GameEngine.ts     # Main fixed-timestep orchestrator, lil-gui & PNG capture
├── physics/
│   ├── controller.ts        # Kinematic capsule controller (coyote jump, glide, roll, slopes)
│   └── world.ts             # cannon-es rigid bodies & pushable pumpkins/barrels/stones/logs
├── shaders/                 # Modular GLSL shaders (terrain, foliage, grass, water, sky, cape, post)
├── textures/brushAtlas.ts   # Procedural brush-stroke, bark, leaf-cluster & paper CanvasTextures
├── ui/                      # Loading screen, Title lockup, HUD, Pause modal & Photo Mode UI
├── utils/                   # Seeded PRNG, 2D Simplex noise, terrain & 4-biome sampler
└── world/                   # Terrain, 5-species recursive trees, landmarks, undergrowth, water, sky, leaves
```

---

## Performance Tips & Tweakable Parameters

- **Quality Presets (`Esc` or `` ` ``)**: Switch between `Low`, `Medium`, `High`, and `Ultra` (adjusts render scale, bloom, shadows, and instanced grass density; automatic gentle downscaling activates if FPS drops below 24 on real GPUs).
- **Painterly Intensity Slider (`0%–100%`)**: Blends the Kuwahara oil-paint pass, Sobel ink strokes, paper texture, and wet-paint shimmer in real time.
- **Time of Day (`0–24h`)**: Scrub smoothly between Golden Dawn (`05:45`), Sunlit Midday (`13:00`), Amber Sunset (`17:45`), and Starry Bioluminescent Night (`22:30`), or toggle `Auto Day Cycle`.
- **Physics Toggles**: Toggle Verlet `Cape Physics` and `Leaf Physics` independently in the Pause menu or `lil-gui` panel.
- **World Tuning**: Edit `src/utils/noise.ts` (`WORLD_SIZE`, `WATER_LEVEL`, `WORLD_LANDMARKS`) or `src/physics/controller.ts` (`walkSpeed`, `runSpeed`, `jumpSpeed`, `glideMaxFallSpeed`) to customize exploration feel.
