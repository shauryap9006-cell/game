import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { SeededRandom } from '../utils/random';

const bakedDerivLookup = new WeakMap<THREE.Texture, THREE.DataTexture>();

export function getBakedDerivTexture(tex?: THREE.Texture | null): THREE.DataTexture | null {
  return tex ? bakedDerivLookup.get(tex) ?? null : null;
}

export interface BrushTextureSet {
  impastoMap: THREE.CanvasTexture;
  barkSmearMap: THREE.CanvasTexture;
  leafClusterMap: THREE.CanvasTexture;
  leafSilhouetteMap: THREE.CanvasTexture;
  grassStrokeMap: THREE.CanvasTexture;
  paperGrainMap: THREE.CanvasTexture;
  softParticleMap: THREE.CanvasTexture;
  brushDerivMap: THREE.DataTexture;
  leafDerivMap: THREE.DataTexture;
  dispose: () => void;
}

function drawWrapped(
  ctx: CanvasRenderingContext2D,
  size: number,
  drawFn: (ox: number, oy: number) => void
): void {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oy = -1; oy <= 1; oy++) {
      drawFn(ox * size, oy * size);
    }
  }
}

/**
 * Tileable 2048x2048 smooth HD oil-gouache brushstroke map:
 * - R: smooth continuous bristle relief height (drives smooth tangent-space relief with zero 8-bit stair-stepping)
 * - G: gentle correlated pigment tone modulation
 * - B: silky raking-light ridge highlight along stroke curvature
 */
function createImpastoStrokeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRandom(10101);

  ctx.fillStyle = 'rgb(128, 128, 128)';
  ctx.fillRect(0, 0, size, size);

  // Layer 1: Broad feathered painterly sweeps with smooth internal gradients (no hard block rects)
  for (let i = 0; i < 620; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const len = rng.range(130, 340);
    const width = rng.range(40, 104);
    const angle = rng.range(-0.30, 0.30) + Math.sin((cy / size) * Math.PI * 2) * 0.16;

    const toneBase = Math.floor(rng.range(108, 152));
    const hVal = Math.min(240, Math.max(40, toneBase + Math.floor(rng.range(-26, 28))));
    const ridgeVal = Math.min(248, Math.max(60, hVal + Math.floor(rng.range(8, 36))));

    drawWrapped(ctx, size, (ox, oy) => {
      ctx.save();
      ctx.translate(cx + ox, cy + oy);
      ctx.rotate(angle);

      const grad = ctx.createLinearGradient(-len * 0.5, 0, len * 0.5, 0);
      grad.addColorStop(0.0, `rgba(${hVal}, ${toneBase}, ${ridgeVal}, 0.0)`);
      grad.addColorStop(0.22, `rgba(${hVal}, ${toneBase}, ${ridgeVal}, 0.34)`);
      grad.addColorStop(0.78, `rgba(${Math.min(255, hVal + 14)}, ${toneBase}, ${Math.min(255, ridgeVal + 16)}, 0.38)`);
      grad.addColorStop(1.0, `rgba(${hVal}, ${toneBase}, ${ridgeVal}, 0.0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.5, width * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Soft curved hog-bristle silk streaks
      const bristles = 5;
      for (let k = 0; k < bristles; k++) {
        const yOff = (k / (bristles - 1) - 0.5) * width * 0.68;
        const delta = k % 2 === 0 ? 18 : -16;
        const br = Math.min(255, Math.max(20, hVal + delta));
        const bb = Math.min(255, Math.max(20, ridgeVal + (k === 0 || k === bristles - 1 ? 20 : -10)));
        ctx.strokeStyle = `rgba(${br}, ${toneBase}, ${bb}, 0.24)`;
        ctx.lineWidth = Math.max(3.0, width * 0.09);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-len * 0.42, yOff);
        ctx.quadraticCurveTo(0, yOff + (k % 2 === 0 ? 5.0 : -5.0), len * 0.42, yOff);
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  // Layer 2: Soft translucent palette-knife elliptical glazes (smooth fades, zero sharp box rectangles)
  for (let i = 0; i < 340; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const len = rng.range(68, 175);
    const width = rng.range(16, 40);
    const angle = rng.range(-0.24, 0.24);
    const bright = rng.next() > 0.48 ? 196 : 76;
    const mid = Math.floor(rng.range(108, 152));

    drawWrapped(ctx, size, (ox, oy) => {
      ctx.save();
      ctx.translate(cx + ox, cy + oy);
      ctx.rotate(angle);
      const glz = ctx.createLinearGradient(0, -width * 0.5, 0, width * 0.5);
      glz.addColorStop(0.0, `rgba(${bright}, ${mid}, ${bright}, 0.0)`);
      glz.addColorStop(0.5, `rgba(${bright}, ${mid}, ${bright}, 0.18)`);
      glz.addColorStop(1.0, `rgba(${bright}, ${mid}, ${bright}, 0.0)`);
      ctx.fillStyle = glz;
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.5, width * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tileable 2048x2048 vertical bark & stratified stone smear map.
 */
function createBarkSmearTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRandom(20202);

  ctx.fillStyle = 'rgb(122, 126, 120)';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 720; i++) {
    const cx = rng.range(0, size);
    const cy = rng.range(0, size);
    const h = rng.range(150, 440);
    const w = rng.range(18, 56);
    const tilt = rng.range(-0.07, 0.07);
    const v = Math.floor(rng.range(72, 198));
    const tone = Math.floor(rng.range(92, 174));

    drawWrapped(ctx, size, (ox, oy) => {
      ctx.save();
      ctx.translate(cx + ox, cy + oy);
      ctx.rotate(tilt);

      const g = ctx.createLinearGradient(-w * 0.5, 0, w * 0.5, 0);
      g.addColorStop(0.0, `rgba(${v}, ${tone}, ${Math.min(240, v + 12)}, 0.0)`);
      g.addColorStop(0.45, `rgba(${v}, ${tone}, ${Math.min(240, v + 16)}, 0.34)`);
      g.addColorStop(1.0, `rgba(${v}, ${tone}, ${Math.min(240, v + 12)}, 0.0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(54, ${tone}, 68, 0.28)`;
      ctx.lineWidth = Math.max(2.6, w * 0.14);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-w * 0.18, -h * 0.42);
      ctx.quadraticCurveTo(w * 0.08, 0, -w * 0.14, h * 0.42);
      ctx.stroke();

      ctx.strokeStyle = `rgba(222, ${tone}, 228, 0.22)`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(w * 0.18, -h * 0.38);
      ctx.lineTo(w * 0.18, h * 0.38);
      ctx.stroke();
      ctx.restore();
    });
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ultra-crisp 2048x2048 Studio Ghibli botanical leaf-cluster cloud texture.
 */
function createLeafClusterTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRandom(30303);

  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;

  for (let i = 0; i < 160; i++) {
    const angle = rng.range(0, Math.PI * 2);
    const dist = Math.pow(rng.next(), 0.58) * size * 0.34;
    const x = cx + Math.cos(angle) * dist;
    const y = cy + Math.sin(angle) * dist;
    const rx = rng.range(72, 168);
    const ry = rng.range(48, 114);
    const rot = angle + rng.range(-0.75, 0.75);

    const lift = 1 - Math.min(1, dist / (size * 0.38));
    const topBias = Math.max(0, (cy - y) / (size * 0.45));
    const tone = Math.floor(156 + topBias * 64 + (1 - lift) * 26 + rng.range(-20, 20));
    const r = Math.min(255, Math.max(115, tone + Math.floor(rng.range(-10, 14))));
    const g = Math.min(255, Math.max(122, tone + Math.floor(rng.range(-5, 12))));
    const b = Math.min(255, Math.max(104, tone - Math.floor(rng.range(4, 16))));

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);

    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.beginPath();
    ctx.moveTo(-rx, 0);
    ctx.bezierCurveTo(-rx * 0.42, -ry * 1.18, rx * 0.45, -ry * 1.08, rx, 0);
    ctx.bezierCurveTo(rx * 0.45, ry * 1.08, -rx * 0.42, ry * 1.18, -rx, 0);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = `rgba(${Math.min(255, r + 30)}, ${Math.min(255, g + 28)}, ${Math.min(255, b + 14)}, 0.44)`;
    ctx.lineWidth = 7.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-rx * 0.58, 0);
    ctx.quadraticCurveTo(0, -ry * 0.16, rx * 0.56, 0);
    ctx.stroke();

    ctx.restore();
  }

  for (let i = 0; i < 64; i++) {
    const angle = rng.range(0, Math.PI * 2);
    const dist = rng.range(size * 0.29, size * 0.45);
    const x = cx + Math.cos(angle) * dist;
    const y = cy + Math.sin(angle) * dist;
    const rx = rng.range(36, 82);
    const ry = rng.range(22, 48);
    const tone = Math.floor(rng.range(194, 250));
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle + rng.range(-0.6, 0.6));
    ctx.fillStyle = `rgb(${tone}, ${tone}, ${Math.max(150, tone - 16)})`;
    ctx.beginPath();
    ctx.moveTo(-rx, 0);
    ctx.quadraticCurveTo(0, -ry * 1.25, rx, 0);
    ctx.quadraticCurveTo(0, ry * 1.25, -rx, 0);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Crisp 512x512 botanical leaf silhouette with anti-aliased midrib & lateral veins.
 */
function createLeafSilhouetteTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(size * 0.5, size * 0.5);
  ctx.scale(4, 4);

  const grad = ctx.createLinearGradient(-46, 0, 50, 0);
  grad.addColorStop(0.0, 'rgb(185, 185, 175)');
  grad.addColorStop(0.55, 'rgb(232, 232, 224)');
  grad.addColorStop(1.0, 'rgb(255, 252, 240)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-54, 0);
  ctx.bezierCurveTo(-24, -36, 18, -32, 54, 0);
  ctx.bezierCurveTo(18, 32, -24, 36, -54, 0);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 245, 0.65)';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-48, 0);
  ctx.quadraticCurveTo(0, -3, 46, 0);
  ctx.stroke();

  ctx.lineWidth = 1.8;
  for (const vx of [-18, 4, 24]) {
    ctx.beginPath();
    ctx.moveTo(vx, 0);
    ctx.lineTo(vx + 12, -15);
    ctx.moveTo(vx, 0);
    ctx.lineTo(vx + 12, 15);
    ctx.stroke();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Silky 512x512 grass blade vascular fiber strip (soft linear-gradient filaments, zero hard blocks).
 */
function createGrassStrokeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRandom(51515);

  ctx.fillStyle = 'rgb(218, 218, 216)';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 160; i++) {
    const x = rng.range(0, size);
    const w = rng.range(5, 18);
    const v = Math.floor(rng.range(188, 250));
    const grad = ctx.createLinearGradient(x - w * 0.5, 0, x + w * 0.5, 0);
    grad.addColorStop(0.0, `rgba(${v}, ${v}, ${v - 10}, 0.0)`);
    grad.addColorStop(0.5, `rgba(${v}, ${v}, ${v - 10}, 0.32)`);
    grad.addColorStop(1.0, `rgba(${v}, ${v}, ${v - 10}, 0.0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(x - w * 0.5, 0, w, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Smooth, noise-free 512x512 fine cold-press linen weave (zero random static grain).
 */
function createPaperGrainTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const warp = Math.sin((x / size) * Math.PI * 96) * 0.5 + 0.5;
      const weft = Math.sin((y / size) * Math.PI * 96) * 0.5 + 0.5;
      const macro = Math.sin((x + y) * 0.06) * Math.cos((x - y) * 0.05) * 3.0;
      const weave = (warp * 0.5 + weft * 0.5) * 8.0 + macro;
      const val = Math.max(232, Math.min(255, Math.round(244 + weave * 0.6)));
      img.data[idx] = val;
      img.data[idx + 1] = val;
      img.data[idx + 2] = Math.max(226, val - 3);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAnisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSoftParticleTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, 4, size * 0.5, size * 0.5, size * 0.48);
  grad.addColorStop(0.0, 'rgba(255, 252, 240, 1.0)');
  grad.addColorStop(0.35, 'rgba(255, 248, 224, 0.72)');
  grad.addColorStop(0.7, 'rgba(255, 236, 196, 0.22)');
  grad.addColorStop(1.0, 'rgba(255, 236, 196, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function bakeCanvasRedDerivPairs(
  canvasA: HTMLCanvasElement,
  stepUvA: number,
  wrapA: boolean,
  canvasB: HTMLCanvasElement | null,
  stepUvB: number,
  wrapB: boolean,
  outSize = 512
): THREE.DataTexture {
  const ctxA = canvasA.getContext('2d')!;
  const wA = canvasA.width;
  const hA = canvasA.height;
  const srcA = ctxA.getImageData(0, 0, wA, hA).data;
  const stepPxA = stepUvA * wA;

  let srcB: Uint8ClampedArray | null = null;
  let wB = 0;
  let hB = 0;
  let stepPxB = 0;
  if (canvasB) {
    const ctxB = canvasB.getContext('2d')!;
    wB = canvasB.width;
    hB = canvasB.height;
    srcB = ctxB.getImageData(0, 0, wB, hB).data;
    stepPxB = stepUvB * wB;
  }

  const out = new Uint8Array(outSize * outSize * 4);
  const sampleRed = (buf: Uint8ClampedArray, w: number, h: number, fx: number, fy: number, wrap: boolean): number => {
    let x0 = Math.floor(fx);
    let y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    let x1 = x0 + 1;
    let y1 = y0 + 1;
    if (wrap) {
      x0 = ((x0 % w) + w) % w;
      x1 = ((x1 % w) + w) % w;
      y0 = ((y0 % h) + h) % h;
      y1 = ((y1 % h) + h) % h;
    } else {
      x0 = Math.max(0, Math.min(w - 1, x0));
      x1 = Math.max(0, Math.min(w - 1, x1));
      y0 = Math.max(0, Math.min(h - 1, y0));
      y1 = Math.max(0, Math.min(h - 1, y1));
    }
    const r00 = buf[(y0 * w + x0) * 4];
    const r10 = buf[(y0 * w + x1) * 4];
    const r01 = buf[(y1 * w + x0) * 4];
    const r11 = buf[(y1 * w + x1) * 4];
    const top = r00 + (r10 - r00) * tx;
    const bot = r01 + (r11 - r01) * tx;
    return (top + (bot - top) * ty) * (1 / 255);
  };

  for (let outY = 0; outY < outSize; outY++) {
    // flipY=false on DataTexture -> outY=0 corresponds to v=0 (bottom of canvas, srcY near h-1)
    const v = (outY + 0.5) / outSize;
    const srcYa = (1.0 - v) * hA - 0.5;
    const srcYb = (1.0 - v) * hB - 0.5;
    for (let outX = 0; outX < outSize; outX++) {
      const u = (outX + 0.5) / outSize;
      const srcXa = u * wA - 0.5;
      const duA = sampleRed(srcA, wA, hA, srcXa + stepPxA, srcYa, wrapA) - sampleRed(srcA, wA, hA, srcXa - stepPxA, srcYa, wrapA);
      // +v moves up in canvas (-y)
      const dvA = sampleRed(srcA, wA, hA, srcXa, srcYa - stepPxA, wrapA) - sampleRed(srcA, wA, hA, srcXa, srcYa + stepPxA, wrapA);

      const idx = (outY * outSize + outX) * 4;
      out[idx] = Math.max(0, Math.min(255, Math.round(duA * 127 + 128)));
      out[idx + 1] = Math.max(0, Math.min(255, Math.round(dvA * 127 + 128)));

      if (srcB) {
        const srcXb = u * wB - 0.5;
        const duB = sampleRed(srcB, wB, hB, srcXb + stepPxB, srcYb, wrapB) - sampleRed(srcB, wB, hB, srcXb - stepPxB, srcYb, wrapB);
        const dvB = sampleRed(srcB, wB, hB, srcXb, srcYb - stepPxB, wrapB) - sampleRed(srcB, wB, hB, srcXb, srcYb + stepPxB, wrapB);
        out[idx + 2] = Math.max(0, Math.min(255, Math.round(duB * 127 + 128)));
        out[idx + 3] = Math.max(0, Math.min(255, Math.round(dvB * 127 + 128)));
      } else {
        out[idx + 2] = 128;
        out[idx + 3] = 255;
      }
    }
  }

  const tex = new THREE.DataTexture(out, outSize, outSize, THREE.RGBAFormat);
  tex.wrapS = wrapA ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = wrapA ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createBrushTextureSet(renderer: THREE.WebGLRenderer): BrushTextureSet {
  const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const impastoMap = createImpastoStrokeTexture(maxAniso);
  const barkSmearMap = createBarkSmearTexture(maxAniso);
  const leafClusterMap = createLeafClusterTexture(maxAniso);
  const leafSilhouetteMap = createLeafSilhouetteTexture(maxAniso);
  const grassStrokeMap = createGrassStrokeTexture(maxAniso);
  const paperGrainMap = createPaperGrainTexture(maxAniso);
  const softParticleMap = createSoftParticleTexture(maxAniso);

  const makeDummyDeriv = () => {
    const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  const brushDerivMap = PERF_FLAGS.opt_baked_brush_derivatives
    ? bakeCanvasRedDerivPairs(impastoMap.image as HTMLCanvasElement, 0.032, true, null, 0.032, true, 512)
    : makeDummyDeriv();
  const leafDerivMap = PERF_FLAGS.opt_baked_brush_derivatives
    ? bakeCanvasRedDerivPairs(leafClusterMap.image as HTMLCanvasElement, 0.006, false, null, 0.006, false, 512)
    : makeDummyDeriv();

  if (PERF_FLAGS.opt_baked_brush_derivatives) {
    bakedDerivLookup.set(impastoMap, brushDerivMap);
    bakedDerivLookup.set(leafClusterMap, leafDerivMap);
  }

  return {
    impastoMap,
    barkSmearMap,
    leafClusterMap,
    leafSilhouetteMap,
    grassStrokeMap,
    paperGrainMap,
    softParticleMap,
    brushDerivMap,
    leafDerivMap,
    dispose: () => {
      impastoMap.dispose();
      barkSmearMap.dispose();
      leafClusterMap.dispose();
      leafSilhouetteMap.dispose();
      grassStrokeMap.dispose();
      paperGrainMap.dispose();
      softParticleMap.dispose();
      brushDerivMap.dispose();
      leafDerivMap.dispose();
    },
  };
}
