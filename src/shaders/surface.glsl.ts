import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { FAST_NORMAL_MATRIX_GLSL, PAINTERLY_COMMON_GLSL, SharedPainterlyUniforms } from './painterlyChunks';

export const SURFACE_VERTEX_SHADER = /* glsl */ `
${FAST_NORMAL_MATRIX_GLSL}
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform float uSwayAmount;
uniform float uReactHero;
uniform vec3 uHeroPos;
uniform vec3 uShakePos;
uniform float uShakeStrength;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying vec3 vInstanceColor;
varying vec3 vLocalPos;

#ifdef USE_VERTEX_ACCENT
attribute vec3 aBaseColor;
attribute vec4 aAccentRim;
varying vec3 vVertBaseColor;
varying vec3 vVertAccentColor;
varying float vVertRimStrength;
#endif

void main() {
  vUv = uv;
  vLocalPos = position;

  #ifdef USE_VERTEX_ACCENT
    vVertBaseColor = aBaseColor;
    vVertAccentColor = aAccentRim.rgb;
    vVertRimStrength = aAccentRim.a;
  #endif

  #ifdef USE_INSTANCING_COLOR
    vInstanceColor = instanceColor;
  #else
    vInstanceColor = vec3(1.0);
  #endif

  vec3 pos = position;
  vec3 worldNormal0;

  #ifdef USE_INSTANCING
    mat4 instModel = modelMatrix * instanceMatrix;
    vec4 instOrigin = instModel * vec4(0.0, 0.0, 0.0, 1.0);
    vec4 baseWorldPosition = instModel * vec4(pos, 1.0);
    mat3 m3 = mat3(instModel);
    worldNormal0 = normalize(transformNormalFast(m3, computeColInvSq(m3), normal));
  #else
    vec4 instOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec4 baseWorldPosition = modelMatrix * vec4(pos, 1.0);
    mat3 m3 = mat3(modelMatrix);
    worldNormal0 = normalize(transformNormalFast(m3, computeColInvSq(m3), normal));
  #endif

  vec4 worldPosition = baseWorldPosition;
  float localY = max(0.0, position.y);

  // World-coherent cantilevered wind bend + tree trunk shake harmonics
  if (uSwayAmount > 0.0001) {
    float gustPhase = dot(instOrigin.xz, uWindDir) * 0.24 + uTime * (1.8 + uWindStrength * 0.65);
    float gust = sin(gustPhase) * 0.68 + cos(gustPhase * 1.9 + instOrigin.x * 0.4) * 0.32;
    float hNorm = min(localY, 1.6);
    float trunkScale = localY > 1.8 ? (localY * localY) * 0.012 : (hNorm * hNorm) * 0.24;
    float sway = (0.12 + 0.42 * gust) * trunkScale * uSwayAmount * uWindStrength;
    worldPosition.x += uWindDir.x * sway;
    worldPosition.z += uWindDir.y * sway;
  }

  // Spring-like botanical hero/parting displacement for flowers, ferns, bushes & shoreline cattails
  if (uReactHero > 0.5 && localY > 0.02) {
    vec2 toStem = worldPosition.xz - uHeroPos.xz;
    float heroDist = length(toStem);
    float bendT = clamp(localY * 1.35, 0.0, 1.0);
    float vertProximity = smoothstep(2.0, 0.0, abs(instOrigin.y - uHeroPos.y));
    float push = (1.0 - smoothstep(0.18, 1.35, heroDist)) * vertProximity * bendT;
    if (push > 0.001) {
      vec2 pushDir = toStem / max(heroDist, 0.01);
      worldPosition.xz += pushDir * push * 0.44;
      worldPosition.y -= push * 0.22;
    }
  }

  // Interactive tree shake impulse when chopping, pressing E or charging into trunks
  if (uShakeStrength > 0.001 && localY > 0.35) {
    float shakeDist = length(instOrigin.xz - uShakePos.xz);
    float shakeMask = (1.0 - smoothstep(1.8, 9.5, shakeDist)) * smoothstep(0.35, 3.2, localY);
    if (shakeMask > 0.001) {
      vec2 awayVec = instOrigin.xz - uHeroPos.xz;
      float awayLen = length(awayVec);
      vec2 awayDir = awayLen > 0.05 ? awayVec / awayLen : vec2(1.0, 0.0);
      float leanAway = pow(min(1.0, uShakeStrength), 1.4) * 0.28;
      float vibX = sin(uTime * 28.0 + instOrigin.x) * uShakeStrength * 0.22;
      float vibZ = cos(uTime * 25.0 + instOrigin.z) * uShakeStrength * 0.18;
      worldPosition.xz += (awayDir * leanAway + vec2(vibX, vibZ)) * shakeMask;
    }
  }

  vec3 bendDelta = worldPosition.xyz - baseWorldPosition.xyz;
  vWorldNormal = normalize(worldNormal0 + vec3(bendDelta.x, 0.0, bendDelta.z) * 0.42);
  vWorldPos = worldPosition.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

export const SURFACE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uBrushMap;
uniform sampler2D uDerivMap;
uniform float uDerivChannel;
uniform sampler2D uAlphaMap;
uniform float uUseAlphaMap;
uniform vec3 uBaseColor;
uniform vec3 uAccentColor;
uniform vec3 uEmissiveColor;
uniform float uEmissiveStrength;
uniform float uNightEmissiveBoost;
uniform float uBrushScale;
uniform float uRimStrength;
uniform float uColorJitter;
uniform float uTime;
uniform vec2 uWindDir;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShadowTint;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform vec3 uSunGlowColor;
uniform float uFogDensity;
uniform float uNightFactor;
uniform float uShimmerStrength;
uniform float uOutlineBoost;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;
varying vec3 vInstanceColor;
varying vec3 vLocalPos;

#ifdef USE_VERTEX_ACCENT
varying vec3 vVertBaseColor;
varying vec3 vVertAccentColor;
varying float vVertRimStrength;
#endif

${PAINTERLY_COMMON_GLSL}

vec3 sampleTriplanar(sampler2D tex, vec3 p, vec3 n, float scale, vec2 shimmer) {
  vec3 blend = abs(n);
  blend = pow(blend, vec3(3.0));
  blend /= (blend.x + blend.y + blend.z + 0.0001);
  vec3 cx = texture2D(tex, p.zy * scale + shimmer).rgb;
  vec3 cy = texture2D(tex, p.xz * scale + shimmer).rgb;
  vec3 cz = texture2D(tex, p.xy * scale + shimmer).rgb;
  return cx * blend.x + cy * blend.y + cz * blend.z;
}

#ifdef USE_BAKED_DERIV
vec2 sampleTriplanarBakedGrad(
  sampler2D derivTex,
  float ch,
  vec3 p,
  vec3 n,
  float scale,
  vec2 shimmer,
  vec3 T,
  vec3 B,
  float eps
) {
  vec3 blend = pow(abs(n), vec3(3.0));
  vec3 activeMask = step(vec3(0.02), blend);
  vec3 normBlend = (blend * activeMask) / max(dot(blend, activeMask), 0.0001);
  float scaleFactor = (eps * scale) / 0.032;
  vec2 outDiff = vec2(0.0);
  if (normBlend.x > 0.0) {
    vec4 s = texture2D(derivTex, p.zy * scale + shimmer);
    vec2 g = (ch > 0.5 ? s.ba : s.rg) * (255.0 / 127.0) - (128.0 / 127.0);
    outDiff.x += normBlend.x * (g.x * T.z + g.y * T.y);
    outDiff.y += normBlend.x * (g.x * B.z + g.y * B.y);
  }
  if (normBlend.y > 0.0) {
    vec4 s = texture2D(derivTex, p.xz * scale + shimmer);
    vec2 g = (ch > 0.5 ? s.ba : s.rg) * (255.0 / 127.0) - (128.0 / 127.0);
    outDiff.x += normBlend.y * (g.x * T.x + g.y * T.z);
    outDiff.y += normBlend.y * (g.x * B.x + g.y * B.z);
  }
  if (normBlend.z > 0.0) {
    vec4 s = texture2D(derivTex, p.xy * scale + shimmer);
    vec2 g = (ch > 0.5 ? s.ba : s.rg) * (255.0 / 127.0) - (128.0 / 127.0);
    outDiff.x += normBlend.z * (g.x * T.x + g.y * T.y);
    outDiff.y += normBlend.z * (g.x * B.x + g.y * B.y);
  }
  return outDiff * scaleFactor;
}
#endif

void main() {
  if (uUseAlphaMap > 0.5) {
    vec4 alphaSample = texture2D(uAlphaMap, vUv);
    if (alphaSample.a < 0.35) discard;
  }

  vec3 N = normalize(vWorldNormal);

  vec2 shimmer = vec2(
    sin(uTime * 0.45 + vWorldPos.x * 0.14 + vWorldPos.y * 0.11),
    cos(uTime * 0.39 + vWorldPos.z * 0.14)
  ) * 0.004 * uShimmerStrength;

  vec3 brush = sampleTriplanar(uBrushMap, vWorldPos, N, uBrushScale, shimmer);
  float strokeHeight = brush.r;
  float strokeTone = brush.g;
  float strokeRidge = brush.b;

  #ifdef USE_VERTEX_ACCENT
    vec3 matBaseColor = vVertBaseColor;
    vec3 matAccentColor = vVertAccentColor;
    float matRimStrength = vVertRimStrength;
  #else
    vec3 matBaseColor = uBaseColor;
    vec3 matAccentColor = uAccentColor;
    float matRimStrength = uRimStrength;
  #endif

  vec3 albedo = mix(matBaseColor, matAccentColor, smoothstep(0.24, 0.78, strokeTone)) * vInstanceColor;
  albedo = shiftHueValue(albedo, (strokeTone - 0.5) * uColorJitter, (strokeHeight - 0.5) * uColorJitter * 1.15);

  float surfWet = 0.0;
  #ifdef USE_WATER_WETNESS
    float hAboveW = vWorldPos.y - (-1.15);
    float wlWet = (1.0 - smoothstep(-0.06, 0.45, hAboveW)) * smoothstep(-3.4, -1.2, hAboveW);
    vec2 wfOff = vWorldPos.xz - vec2(49.0, -24.0);
    float wfSpray = exp(-dot(wfOff, wfOff) / 88.0) * smoothstep(9.5, 0.4, max(0.0, hAboveW));
    surfWet = clamp(max(wlWet, wfSpray * 0.92), 0.0, 1.0);
    albedo *= mix(1.0, 0.52, surfWet);
  #endif

  // Smooth tangent-space triplanar central differences (zero 2x2 hardware dFdx/dFdy quad noise)
  vec3 surfT, surfB;
  computeOrthoBasis(N, surfT, surfB);
  float eps = clamp(0.032 / max(uBrushScale, 0.15), 0.014, 0.14);
  #ifdef USE_BAKED_DERIV
    vec2 dh = sampleTriplanarBakedGrad(uDerivMap, uDerivChannel, vWorldPos, N, uBrushScale, shimmer, surfT, surfB, eps);
    vec3 impastoN = applyTangentSlopeNormal(N, surfT, surfB, dh.x * 4.2, dh.y * 4.2, 0.24);
  #else
    float hL = sampleTriplanar(uBrushMap, vWorldPos - surfT * eps, N, uBrushScale, shimmer).r;
    float hR = sampleTriplanar(uBrushMap, vWorldPos + surfT * eps, N, uBrushScale, shimmer).r;
    float hD = sampleTriplanar(uBrushMap, vWorldPos - surfB * eps, N, uBrushScale, shimmer).r;
    float hU = sampleTriplanar(uBrushMap, vWorldPos + surfB * eps, N, uBrushScale, shimmer).r;
    vec3 impastoN = applyTangentSlopeNormal(N, surfT, surfB, (hR - hL) * 4.2, (hU - hD) * 4.2, 0.24);
  #endif

  float cloudSun = sampleCloudShadow(vWorldPos.xz, uTime, uWindDir);
  vec3 lit = applyPainterlyLighting(
    albedo,
    impastoN,
    vWorldPos,
    uSunDir,
    uSunColor,
    uShadowTint,
    uSkyColor,
    uSunGlowColor,
    strokeHeight,
    strokeRidge,
    max(matRimStrength, surfWet * 0.46),
    mix(0.84, 1.0, cloudSun)
  );

  #ifdef USE_WATER_WETNESS
    if (surfWet > 0.01 && vWorldPos.y > -1.16) {
      vec3 wetView = normalize(cameraPosition - vWorldPos);
      vec3 wetHalf = normalize(uSunDir + wetView);
      float wetFresnel = 0.04 + 0.96 * pow(1.0 - max(dot(wetView, impastoN), 0.0), 5.0);
      float wetGlint = pow(max(dot(impastoN, wetHalf), 0.0), 64.0);
      lit += (uSunColor * wetGlint * 0.62 + uSkyColor * wetFresnel * 0.28) * surfWet * smoothstep(-0.06, 0.06, vWorldPos.y - (-1.15));
    }
  #endif

  // Soft atmospheric grazing rim without harsh dark ink darkening across world models
  float glowAmt = uEmissiveStrength + uNightEmissiveBoost * uNightFactor;
  if (glowAmt > 0.001) {
    float pulse = 0.88 + 0.12 * sin(uTime * 2.4 + vWorldPos.x * 0.6 + vWorldPos.z * 0.6);
    lit += mix(uEmissiveColor, uEmissiveColor * vInstanceColor, 0.72) * glowAmt * pulse;
  }

  vec3 finalCol = applyPaintedFog(lit, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);
  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface PainterlySurfaceOptions {
  baseColor: THREE.ColorRepresentation;
  accentColor?: THREE.ColorRepresentation;
  emissiveColor?: THREE.ColorRepresentation;
  emissiveStrength?: number;
  nightEmissiveBoost?: number;
  brushMap: THREE.Texture;
  alphaMap?: THREE.Texture;
  brushScale?: number;
  strokeContrast?: number;
  rimStrength?: number;
  colorJitter?: number;
  swayAmount?: number;
  reactToHero?: boolean;
  outlineBoost?: number;
  side?: THREE.Side;
}

export function createPainterlySurfaceMaterial(
  shared: SharedPainterlyUniforms,
  opts: PainterlySurfaceOptions
): THREE.ShaderMaterial {
  const base = new THREE.Color(opts.baseColor);
  const accent = opts.accentColor
    ? new THREE.Color(opts.accentColor)
    : base.clone().offsetHSL(0.03, 0.06, 0.09);
  const contrast = opts.strokeContrast ?? 0.65;

  // Close-up foreground props/stone stay on exact central-difference relief so cel-ramp steps remain pixel-identical;
  // terrain & foliage shaders consume the baked derivative maps across high-overdraw landscape pixels.
  const derivMap = null;
  const derivChannel = 0.0;
  const surfDefines: Record<string, string> = {};
  if (PERF_FLAGS.feat_water_wetness_underwater) {
    surfDefines.USE_WATER_WETNESS = '';
  }

  return new THREE.ShaderMaterial({
    vertexShader: SURFACE_VERTEX_SHADER,
    fragmentShader: SURFACE_FRAGMENT_SHADER,
    side: opts.side ?? THREE.FrontSide,
    defines: Object.keys(surfDefines).length > 0 ? surfDefines : undefined,
    uniforms: {
      uBrushMap: { value: opts.brushMap },
      uDerivMap: { value: derivMap ?? opts.brushMap },
      uDerivChannel: { value: derivChannel },
      uAlphaMap: { value: opts.alphaMap ?? opts.brushMap },
      uUseAlphaMap: { value: opts.alphaMap ? 1.0 : 0.0 },
      uBaseColor: { value: base },
      uAccentColor: { value: accent },
      uEmissiveColor: { value: new THREE.Color(opts.emissiveColor ?? 0x000000) },
      uEmissiveStrength: { value: opts.emissiveStrength ?? 0.0 },
      uNightEmissiveBoost: { value: opts.nightEmissiveBoost ?? 0.0 },
      uBrushScale: { value: opts.brushScale ?? 0.35 },
      uRimStrength: { value: opts.rimStrength ?? 0.28 },
      uColorJitter: { value: (opts.colorJitter ?? 0.14) * contrast },
      uSwayAmount: { value: opts.swayAmount ?? 0.0 },
      uReactHero: { value: opts.reactToHero ? 1.0 : 0.0 },
      uHeroPos: shared.uHeroPos,
      uShakePos: shared.uShakePos,
      uShakeStrength: shared.uShakeStrength,
      uOutlineBoost: { value: opts.outlineBoost ?? 0.0 },
      uTime: shared.uTime,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uShadowTint: shared.uShadowTint,
      uSkyColor: shared.uSkyColor,
      uFogColor: shared.uFogColor,
      uSunGlowColor: shared.uSunGlowColor,
      uFogDensity: shared.uFogDensity,
      uWindDir: shared.uWindDir,
      uWindStrength: shared.uWindStrength,
      uNightFactor: shared.uNightFactor,
      uShimmerStrength: shared.uShimmerStrength,
    },
  });
}

export function createInkOutlineMaterial(
  shared: SharedPainterlyUniforms,
  thickness = 0.022,
  color: THREE.ColorRepresentation = 0x241c2c
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uThickness: { value: thickness },
      uColor: { value: new THREE.Color(color) },
      uTime: shared.uTime,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
    },
    vertexShader: /* glsl */ `
      uniform float uThickness;
      uniform float uTime;
      varying vec3 vWorldPos;
      void main() {
        #ifdef USE_INSTANCING
          mat4 instModel = modelMatrix * instanceMatrix;
        #else
          mat4 instModel = modelMatrix;
        #endif
        vec3 baseWorld = (instModel * vec4(position, 1.0)).xyz;
        float dist = length(cameraPosition - baseWorld);
        float distScale = clamp(dist * 0.055, 0.55, 1.35);
        float wobble = 1.0 + sin(position.y * 14.0 + position.x * 11.0 + uTime * 1.4) * 0.08;
        vec3 nDir = length(normal) > 1e-5 ? normalize(normal) : vec3(0.0, 1.0, 0.0);
        vec3 extruded = position + nDir * (uThickness * wobble * distScale);
        vec4 worldPos = instModel * vec4(extruded, 1.0);
        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vWorldPos;
      void main() {
        float dist = length(cameraPosition - vWorldPos);
        float fogAmt = clamp(1.0 - exp(-pow(dist * uFogDensity, 1.45)), 0.0, 0.92);
        gl_FragColor = vec4(mix(uColor, uFogColor, fogAmt), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
  });
}
