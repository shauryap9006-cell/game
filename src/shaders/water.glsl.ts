import { PAINTERLY_COMMON_GLSL } from './painterlyChunks';

/**
 * Monet-inspired swirling painted water & waterfall shader:
 * - Visible horizontal impasto ripples drifting downstream
 * - Stylized gouache shoreline foam strokes & sun sparkle dabs
 * - Soft sky reflection tinting that transforms across dawn, midday, sunset, and night
 */
export const WATER_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform float uFlowSpeed;
uniform float uIsWaterfall;

varying vec3 vWorldPos;
varying vec2 vUv;
varying float vWaveHeight;
varying vec3 vWaveNormal;
varying float vViewZ;

void main() {
  vUv = uv;
  vec3 pos = position;

  if (uIsWaterfall < 0.5) {
    float p1 = pos.x * 0.58 + uTime * (1.9 + uFlowSpeed * 0.35);
    float p2 = pos.z * 0.48 - uTime * (1.45 + uFlowSpeed * 0.55);
    float p3 = (pos.x * 0.35 + pos.z * 0.72) - uTime * 2.4;
    float wave = sin(p1) * 0.022 + cos(p2) * 0.020 + sin(p3) * 0.012;
    float dwDx = cos(p1) * 0.58 * 0.022 + cos(p3) * 0.35 * 0.012;
    float dwDz = -sin(p2) * 0.48 * 0.020 + cos(p3) * 0.72 * 0.012;
    pos.y += wave;
    vWaveHeight = wave;
    vWaveNormal = normalize(vec3(-dwDx, 1.0, -dwDz));
  } else {
    float ripple = sin(uv.y * 14.0 - uTime * 6.5 + uv.x * 5.0) * 0.12;
    pos.z += ripple;
    vWaveHeight = ripple;
    vWaveNormal = normalize(mat3(modelMatrix) * normal);
  }

  vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
  vec4 mvPos = viewMatrix * worldPosition;
  vWorldPos = worldPosition.xyz;
  vViewZ = -mvPos.z;
  gl_Position = projectionMatrix * mvPos;
}
`;

export const WAKE_SIM_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const WAKE_SIM_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tPrevWake;
uniform vec2 uShiftUv;
uniform float uTexelStep;
uniform float uDamping;
uniform vec2 uHeroLocalUv;
uniform float uHeroImpulse;
uniform vec2 uPlungeLocalUv;
uniform float uPlungeStrength;
uniform vec2 uKoiUv0;
uniform vec2 uKoiUv1;
uniform float uKoiActive0;
uniform float uKoiActive1;
uniform float uTime;

varying vec2 vUv;

vec3 samplePrev(vec2 uv) {
  if (uv.x < 0.012 || uv.x > 0.988 || uv.y < 0.012 || uv.y > 0.988) {
    return vec3(0.0);
  }
  return texture2D(tPrevWake, uv).rgb;
}

void main() {
  vec2 prevUv = vUv + uShiftUv;
  vec3 c = samplePrev(prevUv);
  float hCurr = c.r;
  float hPrev = c.g;
  float foamPrev = c.b;

  float hL = samplePrev(prevUv - vec2(uTexelStep, 0.0)).r;
  float hR = samplePrev(prevUv + vec2(uTexelStep, 0.0)).r;
  float hD = samplePrev(prevUv - vec2(0.0, uTexelStep)).r;
  float hU = samplePrev(prevUv + vec2(0.0, uTexelStep)).r;
  float avg = 0.25 * (hL + hR + hD + hU);

  float hNext = (2.0 * hCurr - hPrev + 0.36 * (avg - hCurr)) * uDamping;
  float foam = foamPrev * 0.965;

  if (uHeroImpulse > 0.001) {
    float dHero = length(vUv - uHeroLocalUv);
    float heroWave = exp(-(dHero * dHero) / 0.00075);
    hNext -= heroWave * uHeroImpulse;
    foam = max(foam, heroWave * clamp(uHeroImpulse * 1.9, 0.0, 0.85));
  }

  if (uPlungeStrength > 0.001) {
    float dPlunge = length(vUv - uPlungeLocalUv);
    float boil = exp(-(dPlunge * dPlunge) / 0.0075) * sin(dPlunge * 58.0 - uTime * 9.5);
    hNext += boil * 0.045 * uPlungeStrength;
    foam = max(foam, exp(-(dPlunge * dPlunge) / 0.009) * 0.72 * uPlungeStrength);
  }

  if (uKoiActive0 > 0.5) {
    float dK0 = length(vUv - uKoiUv0);
    hNext -= exp(-(dK0 * dK0) / 0.00028) * 0.055;
  }
  if (uKoiActive1 > 0.5) {
    float dK1 = length(vUv - uKoiUv1);
    hNext -= exp(-(dK1 * dK1) / 0.00028) * 0.055;
  }

  hNext = clamp(hNext, -0.75, 0.75);
  gl_FragColor = vec4(hNext, clamp(hCurr, -0.75, 0.75), clamp(foam, 0.0, 1.0), 1.0);
}
`;

export const WATERFALL_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform float uScrollSpeed;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vViewZ;

void main() {
  vUv = uv;
  float fallT = clamp(1.0 - uv.y, 0.0, 1.0);
  vec3 pos = position;
  float bulge = sin(uv.y * 12.0 + uTime * uScrollSpeed * 4.5 + uv.x * 6.0) * 0.09 * smoothstep(0.05, 0.85, fallT);
  pos += normal * bulge;

  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vec4 mv = viewMatrix * wp;
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vViewZ = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

export const WATERFALL_FRAGMENT_SHADER = /* glsl */ `
#include <packing>
uniform sampler2D uImpastoMap;
uniform sampler2D tWaterfallStreaks;
uniform sampler2D tOpaqueDepth;
uniform vec2 uScreenSize;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uHasOpaqueCopy;
uniform float uUseStreaksMap;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform vec3 uSunGlowColor;
uniform float uFogDensity;
uniform float uNightFactor;
uniform float uTintBoost;
uniform float uScrollSpeed;
uniform float uAlphaScale;
uniform float uLayerIndex;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying float vViewZ;

${PAINTERLY_COMMON_GLSL}

void main() {
  // Normalized vertical drop coordinate [0 = lip crest .. 1 = plunge pool]
  float fallT = clamp(1.0 - vUv.y, 0.0, 1.0);
  // Gravity acceleration integral: falling water stretches faster with sqrt(2gh)
  float accelCoord = fallT * (0.48 + 0.92 * sqrt(0.06 + fallT));
  float tClock = uTime * uScrollSpeed;

  vec2 uvMain = vec2(vUv.x * (1.85 + uLayerIndex * 0.45), accelCoord * 1.65 - tClock * 1.12);
  vec2 uvFine = vec2(vUv.x * (3.1 + uLayerIndex * 0.65) + 0.27, accelCoord * 2.55 - tClock * 1.48);

  vec4 stA = uUseStreaksMap > 0.5
    ? texture2D(tWaterfallStreaks, uvMain)
    : vec4(texture2D(uImpastoMap, uvMain).rgb, 0.72);
  vec4 stB = uUseStreaksMap > 0.5
    ? texture2D(tWaterfallStreaks, uvFine)
    : vec4(texture2D(uImpastoMap, uvFine).rgb, 0.65);

  float filaments = clamp(stA.r * 0.62 + stB.r * 0.52, 0.0, 1.0);
  float churn = clamp(stA.g * 0.55 + stB.g * 0.45, 0.0, 1.0);
  float fineSpray = stB.b;

  // Lip rollover glow + free-fall filament breakup + churning plunge aeration
  float lipFold = smoothstep(0.18, 0.0, fallT);
  float plungeBoil = smoothstep(0.68, 0.99, fallT);
  float breakup = mix(filaments, max(filaments, churn), fallT * 0.55);

  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(gl_FrontFacing ? vWorldNormal : -vWorldNormal);
  float NdotL = max(dot(N, uSunDir), 0.0);
  float backScatter = pow(max(dot(-viewDir, uSunDir), 0.0), 3.0) * 0.28;

  vec3 coreBody = mix(vec3(0.07, 0.34, 0.46), vec3(0.03, 0.13, 0.24), uNightFactor);
  vec3 aerateCol = mix(
    vec3(0.84, 0.93, 0.96) * (uSkyColor * 0.36 + uSunColor * (0.48 + 0.22 * NdotL) + vec3(0.18 + backScatter)),
    vec3(0.42, 0.58, 0.76),
    uNightFactor * 0.70
  );

  float foamAmt = clamp(breakup * (0.58 + uLayerIndex * 0.14) + lipFold * 0.45 + plungeBoil * 0.72, 0.0, 0.95);
  vec3 col = mix(coreBody, aerateCol, foamAmt) * uTintBoost;

  // Ragged droplet feathering at cascade edges + smooth bottom plunge sink (eliminates razor quad line)
  float edgeNoise = (churn - 0.5) * 0.18 + (fineSpray - 0.5) * 0.12;
  float horizMask = smoothstep(0.0, 0.17, vUv.x + edgeNoise) * smoothstep(1.0, 0.83, vUv.x - edgeNoise);
  float vertSoft = smoothstep(1.0, 0.92, vUv.y + (churn - 0.5) * 0.04) * smoothstep(0.0, 0.10, vUv.y + (filaments - 0.5) * 0.06);

  float depthFade = 1.0;
  if (uHasOpaqueCopy > 0.5) {
    vec2 sUv = clamp(gl_FragCoord.xy / max(uScreenSize, vec2(1.0)), vec2(0.001), vec2(0.999));
    float rawZ = texture2D(tOpaqueDepth, sUv).x;
    float sceneZ = rawZ >= 0.9999 ? uCameraFar : -perspectiveDepthToViewZ(rawZ, uCameraNear, uCameraFar);
    depthFade = clamp((sceneZ - vViewZ) * 1.45, 0.0, 1.0);
  }

  float sheetDensity = mix(0.62, 0.92, foamAmt) * (1.0 - uLayerIndex * 0.16);
  float alpha = clamp(sheetDensity * horizMask * vertSoft * depthFade * uAlphaScale, 0.0, 0.94);
  if (alpha < 0.015) discard;

  vec3 fogged = applyPaintedFog(col, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);
  gl_FragColor = vec4(fogged, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const WATERFALL_MIST_VERTEX_SHADER = /* glsl */ `
attribute vec4 aMistParam; // x=tileIndex(0..15), y=lifePhase(0..1), z=alphaMul, w=rollAngle

uniform float uTime;
uniform vec3 uPlungeCenter;

varying vec2 vAtlasUv;
varying float vLifeAlpha;
varying float vViewZ;
varying vec3 vWorldPos;

void main() {
  float life = fract(aMistParam.y + uTime * (0.26 + mod(aMistParam.x, 4.0) * 0.04));
  float fade = sin(life * 3.14159265);
  vLifeAlpha = clamp(fade * aMistParam.z, 0.0, 1.0);

  vec4 mvCenter = viewMatrix * modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  // Subtle sprite billboard expansion in view XY using instanceMatrix scale
  float sx = length(vec3(instanceMatrix[0].xyz));
  float sy = length(vec3(instanceMatrix[1].xyz));
  float c = cos(aMistParam.w + life * 0.55);
  float s = sin(aMistParam.w + life * 0.55);
  vec2 rotated = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
  mvCenter.xy += rotated * vec2(sx, sy);

  vViewZ = -mvCenter.z;
  vWorldPos = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;

  float tile = mod(floor(aMistParam.x + life * 2.0), 16.0);
  float col = mod(tile, 4.0);
  float row = floor(tile / 4.0);
  vAtlasUv = (vec2(col, row) + uv) * 0.25;

  gl_Position = projectionMatrix * mvCenter;
}
`;

export const WATERFALL_MIST_FRAGMENT_SHADER = /* glsl */ `
#include <packing>
uniform sampler2D tMistAtlas;
uniform sampler2D tOpaqueDepth;
uniform vec2 uScreenSize;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uHasOpaqueCopy;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform float uNightFactor;

varying vec2 vAtlasUv;
varying float vLifeAlpha;
varying float vViewZ;
varying vec3 vWorldPos;

void main() {
  vec4 mist = texture2D(tMistAtlas, vAtlasUv);
  float softDepth = 1.0;
  if (uHasOpaqueCopy > 0.5) {
    vec2 sUv = clamp(gl_FragCoord.xy / max(uScreenSize, vec2(1.0)), vec2(0.001), vec2(0.999));
    float rawZ = texture2D(tOpaqueDepth, sUv).x;
    float sceneZ = rawZ >= 0.9999 ? uCameraFar : -perspectiveDepthToViewZ(rawZ, uCameraNear, uCameraFar);
    softDepth = clamp((sceneZ - vViewZ) * 0.95, 0.0, 1.0);
  }

  float alpha = mist.a * vLifeAlpha * softDepth * 0.42;
  if (alpha < 0.008) discard;

  vec3 dayTint = mix(uSkyColor * 0.65 + uSunColor * 0.35, vec3(0.86, 0.94, 0.98), 0.58);
  vec3 nightTint = vec3(0.32, 0.45, 0.64);
  vec3 col = mix(dayTint, nightTint, uNightFactor * 0.72) * mist.rgb;
  col = min(col, vec3(0.84));
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const WATER_FRAGMENT_SHADER = /* glsl */ `
#include <packing>
uniform sampler2D uImpastoMap;
uniform sampler2D tFlowSdfMap;
uniform sampler2D tNormalMapA;
uniform sampler2D tNormalMapB;
uniform sampler2D tOpaqueColor;
uniform sampler2D tOpaqueDepth;
uniform samplerCube tSkyCube;
uniform sampler2D tWakeMap;
uniform vec4 uFlowBounds;
uniform vec4 uWakeBounds;
uniform vec2 uScreenSize;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uHasOpaqueCopy;
uniform float uUseFlowMap;
uniform float uUsePhysicalOptics;
uniform float uUseSkyCube;
uniform float uUseWakeSim;
uniform float uUseReflFoam;
uniform float uDiscardInLake;
uniform float uTime;
uniform float uFlowSpeed;
uniform float uIsWaterfall;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform vec3 uSunGlowColor;
uniform float uFogDensity;
uniform float uNightFactor;

varying vec3 vWorldPos;
varying vec2 vUv;
varying float vWaveHeight;
varying vec3 vWaveNormal;
varying float vViewZ;

${PAINTERLY_COMMON_GLSL}

vec3 unpackNormalTangent(vec3 nTex, vec2 flowDir, float scale) {
  vec2 perp = vec2(-flowDir.y, flowDir.x);
  vec2 tn = (nTex.xy * 2.0 - 1.0) * scale;
  vec2 worldXz = flowDir * tn.y + perp * tn.x;
  return normalize(vec3(worldXz.x, max(0.2, nTex.z), worldXz.y));
}

void main() {
  if (uDiscardInLake > 0.5 && length(vWorldPos.xz - vec2(228.0, 145.0)) < 65.85) {
    discard;
  }

  vec2 flowUv = vWorldPos.xz * 0.085 - vec2(0.0, uTime * 0.16 * uFlowSpeed);
  if (uIsWaterfall < 0.5 && uUseFlowMap > 0.5 && uUsePhysicalOptics > 0.5) {
    vec2 mapUv = clamp((vWorldPos.xz - uFlowBounds.xy) * uFlowBounds.zw, vec2(0.0), vec2(1.0));
    vec4 flowSample = texture2D(tFlowSdfMap, mapUv);
    vec2 flowDir = flowSample.rg * 2.0 - 1.0;
    float dirLen = length(flowDir);
    flowDir = dirLen > 0.05 ? flowDir / dirLen : vec2(0.0, 1.0);
    float flowMag = mix(0.24, 1.32, flowSample.b);
    float sdfClear = clamp((flowSample.a - 1.0 / 255.0) * (255.0 / 254.0), 0.0, 1.0);

    // Dual-phase flow advection (zero seam cycling along river bends & obstacles)
    float cycleTime = uTime * 0.42 * max(0.22, uFlowSpeed) * flowMag;
    float phase0 = fract(cycleTime);
    float phase1 = fract(cycleTime + 0.5);
    float flowBlend = abs(phase0 * 2.0 - 1.0);

    vec2 uvA = vWorldPos.xz * 0.14;
    vec2 uvB = vWorldPos.xz * 0.27;
    vec3 nA0 = texture2D(tNormalMapA, uvA - flowDir * phase0 * 1.5).rgb;
    vec3 nA1 = texture2D(tNormalMapA, uvA - flowDir * phase1 * 1.5 + vec2(0.37, 0.61)).rgb;
    vec3 nB0 = texture2D(tNormalMapB, uvB - flowDir * phase0 * 2.1 + vec2(0.21, -0.43)).rgb;
    vec3 nB1 = texture2D(tNormalMapB, uvB - flowDir * phase1 * 2.1 + vec2(0.57, 0.19)).rgb;

    float distAtten = 1.0 - smoothstep(22.0, 145.0, vViewZ);
    float normScale = (0.30 + 0.70 * distAtten) * mix(0.65, 1.15, flowSample.b);
    vec3 wnA = unpackNormalTangent(mix(nA0, nA1, flowBlend), flowDir, 0.38 * normScale);
    vec3 wnB = unpackNormalTangent(mix(nB0, nB1, flowBlend), flowDir, 0.24 * normScale);
    vec3 waveN = normalize(vec3(wnA.x + wnB.x, 1.0, wnA.z + wnB.z) + vec3(vWaveNormal.x, 0.0, vWaveNormal.z) * 0.45);

    float wakeFoam = 0.0;
    if (uUseWakeSim > 0.5) {
      vec2 wakeUv = (vWorldPos.xz - uWakeBounds.xy) * uWakeBounds.zw;
      float wakeEdge = smoothstep(0.02, 0.10, wakeUv.x) * smoothstep(0.98, 0.90, wakeUv.x)
                     * smoothstep(0.02, 0.10, wakeUv.y) * smoothstep(0.98, 0.90, wakeUv.y);
      if (wakeEdge > 0.001) {
        float wStep = 1.0 / 128.0;
        vec3 wakeSample = texture2D(tWakeMap, wakeUv).rgb;
        float hL = texture2D(tWakeMap, wakeUv - vec2(wStep, 0.0)).r;
        float hR = texture2D(tWakeMap, wakeUv + vec2(wStep, 0.0)).r;
        float hD = texture2D(tWakeMap, wakeUv - vec2(0.0, wStep)).r;
        float hU = texture2D(tWakeMap, wakeUv + vec2(0.0, wStep)).r;
        vec3 wakeN = vec3((hL - hR) * 3.8 * wakeEdge, 0.0, (hD - hU) * 3.8 * wakeEdge);
        waveN = normalize(waveN + wakeN);
        wakeFoam = wakeSample.b * wakeEdge * 0.78;
      }
    }

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec2 screenUv = clamp(gl_FragCoord.xy / max(uScreenSize, vec2(1.0)), vec2(0.001), vec2(0.999));

    if (!gl_FrontFacing) {
      // Underwater view looking UP at water underside: Snell's Window (~48.6 deg) + Total Internal Reflection
      vec3 underN = -waveN;
      float cosUnder = max(dot(viewDir, underN), 0.0);
      float snellWindow = smoothstep(0.54, 0.72, cosUnder);
      float snellRim = exp(-pow((cosUnder - 0.65) * 9.0, 2.0));
      vec3 skyReflUnder = mix(vec3(0.03, 0.22, 0.32), vec3(0.015, 0.06, 0.16), uNightFactor);
      vec3 refractedUp = mix(uSkyColor * 0.80, uSunGlowColor * 0.96, 0.28);
      if (uHasOpaqueCopy > 0.5) {
        vec2 upUv = clamp(screenUv + waveN.xz * 0.048, vec2(0.002), vec2(0.998));
        refractedUp = texture2D(tOpaqueColor, upUv).rgb;
      }
      // Subtle capillary shimmer inside TIR dome + solar crown inside Snell cone
      float tirWave = smoothstep(0.45, 0.90, wnA.x * 0.5 + 0.5);
      vec3 tirCol = mix(skyReflUnder, mix(uSkyColor, vec3(0.12, 0.48, 0.58), 0.6), tirWave * 0.36);
      float sunCore = pow(max(dot(-viewDir, uSunDir), 0.0), 14.0) * snellWindow * (1.0 - uNightFactor * 0.8);
      vec3 underCol = mix(tirCol, refractedUp * vec3(0.84, 0.96, 1.0), snellWindow);
      underCol += uSunColor * (sunCore * 0.48 + snellRim * 0.14 * (1.0 - uNightFactor * 0.7));
      gl_FragColor = vec4(underCol, mix(0.88, 0.96, snellWindow));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      return;
    }

    float opticalDepth = 0.75 * sdfClear;
    float verticalDepth = 0.65 * sdfClear;
    vec3 origScene = vec3(0.0);
    vec3 refractedScene = vec3(0.0);

    if (uHasOpaqueCopy > 0.5) {
      float rawSceneZ = texture2D(tOpaqueDepth, screenUv).x;
      float sceneLinearZ = rawSceneZ >= 0.9999 ? uCameraFar : -perspectiveDepthToViewZ(rawSceneZ, uCameraNear, uCameraFar);
      opticalDepth = max(0.0, sceneLinearZ - vViewZ);
      verticalDepth = opticalDepth * max(0.24, abs(viewDir.y));

      origScene = texture2D(tOpaqueColor, screenUv).rgb;
      // Depth-clamped refraction offset so shallow edges stay flush and dry objects never bleed
      float refrAmt = 0.028 * smoothstep(0.04, 0.52, opticalDepth) * (0.35 + 0.65 * distAtten);
      vec2 refrUv = clamp(screenUv + waveN.xz * refrAmt, vec2(0.002), vec2(0.998));
      float rawRefrZ = texture2D(tOpaqueDepth, refrUv).x;
      float refrLinearZ = rawRefrZ >= 0.9999 ? uCameraFar : -perspectiveDepthToViewZ(rawRefrZ, uCameraNear, uCameraFar);
      float refrDepth = refrLinearZ - vViewZ;
      if (refrDepth <= 0.015) {
        refrUv = screenUv;
      } else {
        opticalDepth = mix(opticalDepth, refrDepth, 0.65);
      }
      refractedScene = texture2D(tOpaqueColor, refrUv).rgb;
    }

    // Physical Beer-Lambert exponential RGB attenuation (R absorbs fastest, G medium, B deepest)
    vec3 sigma = mix(vec3(1.18, 0.44, 0.32), vec3(1.45, 0.72, 0.48), uNightFactor);
    vec3 transmittance = exp(-sigma * clamp(opticalDepth, 0.0, 5.5));
    vec3 shallowScatter = mix(vec3(0.09, 0.42, 0.46), vec3(0.03, 0.14, 0.24), uNightFactor);
    vec3 deepScatter = mix(vec3(0.025, 0.14, 0.22), vec3(0.015, 0.04, 0.11), uNightFactor);
    vec3 scatterCol = mix(shallowScatter, deepScatter, smoothstep(0.35, 1.8, verticalDepth));
    scatterCol *= mix(uSkyColor * 0.45 + uSunColor * 0.45, uSkyColor * 0.42, uNightFactor);

    // Subtle refracted seabed/bed rock caustic bands visible on shallow riverbed
    float c1 = vnoise2(vWorldPos.xz * 1.15 - flowDir * uTime * 0.42 * flowMag);
    float c2 = vnoise2(vWorldPos.xz * 1.95 + vec2(-flowDir.y, flowDir.x) * uTime * 0.31);
    float caustics = smoothstep(0.72, 0.96, 1.0 - abs(c1 - c2)) * exp(-verticalDepth * 0.85) * smoothstep(0.04, 0.24, verticalDepth);

    vec3 bodyCol = uHasOpaqueCopy > 0.5
      ? refractedScene * transmittance + (scatterCol * (vec3(1.0) - transmittance) + uSunColor * caustics * 0.24 * (1.0 - uNightFactor * 0.7))
      : mix(shallowScatter, deepScatter, smoothstep(0.15, 1.0, sdfClear));

    // Schlick Fresnel reflection (F0 = 0.02) using live sky cubemap + distance mip roughness
    float NdotV = max(dot(viewDir, waveN), 0.001);
    float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
    vec3 reflColor = mix(uSkyColor * 0.88, uSunGlowColor, clamp(0.15 + pow(1.0 - NdotV, 2.0) * 0.35, 0.0, 0.55));
    if (uUseReflFoam > 0.5 && uUseSkyCube > 0.5) {
      vec3 reflDir = reflect(-viewDir, waveN);
      reflDir.y = max(reflDir.y, 0.04);
      float waveRough = clamp((abs(wnA.x + wnB.x) + abs(wnA.z + wnB.z)) * 0.72, 0.0, 1.4);
      float reflLod = mix(0.35, 3.85, 1.0 - distAtten) + waveRough;
      vec3 envSample = textureCubeLodEXT(tSkyCube, normalize(reflDir), reflLod).rgb;
      reflColor = mix(envSample, uFogColor, clamp((1.0 - distAtten) * 0.34, 0.0, 0.42));
    }
    vec3 waterSurfaceCol = mix(bodyCol, reflColor, clamp(fresnel * 0.88, 0.02, 0.90));

    // Specular sun glints attenuated over distance & grazing angle
    vec3 halfVec = normalize(uSunDir + viewDir);
    float specPow = mix(116.0, 26.0, 1.0 - distAtten);
    float spec = pow(max(dot(waveN, halfVec), 0.0), specPow);
    float grazeMask = smoothstep(0.02, 0.30, NdotV);
    waterSurfaceCol += uSunColor * spec * (0.72 * distAtten + 0.12) * grazeMask;

    if (uUseReflFoam > 0.5) {
      float fTexA = texture2D(uImpastoMap, vWorldPos.xz * 0.28 - flowDir * phase0 * 1.6).r;
      float fTexB = texture2D(uImpastoMap, vWorldPos.xz * 0.28 - flowDir * phase1 * 1.6 + vec2(0.41, 0.29)).r;
      float foamRaw = mix(fTexA, fTexB, flowBlend);
      float fineBreak = vnoise2(vWorldPos.xz * 2.15 - flowDir * uTime * 0.72);
      float cellBreak = vnoise2(vWorldPos.xz * 0.62 + vec2(3.1, -1.7));
      float lacyNoise = smoothstep(0.44, 0.82, foamRaw * 0.62 + fineBreak * 0.38);

      float shoreBand = (1.0 - smoothstep(0.015, 0.19, verticalDepth)) * smoothstep(0.008, 0.045, verticalDepth);
      float shorePatch = smoothstep(0.32, 0.74, cellBreak) * (0.42 + 0.58 * flowSample.b);
      float shoreSurge = 0.62 + 0.38 * sin(uTime * 1.75 + vWorldPos.x * 0.35 + vWorldPos.z * 0.28);
      float shoreFoam = shoreBand * shorePatch * shoreSurge * lacyNoise * 0.68;

      float obsFoam = (1.0 - smoothstep(0.04, 0.32, sdfClear)) * smoothstep(0.32, 1.05, flowMag) * lacyNoise * 0.78;
      float rapidsFoam = smoothstep(0.56, 0.92, flowSample.b) * smoothstep(0.44, 0.85, foamRaw) * 0.54;

      vec2 plungeVec = vWorldPos.xz - vec2(47.4, -22.6);
      float plungeSq = dot(plungeVec, plungeVec);
      float plungeFoam = exp(-plungeSq / 26.0) * (0.36 + 0.64 * lacyNoise) * 0.86;

      float totalFoam = clamp(shoreFoam + obsFoam + rapidsFoam + plungeFoam + wakeFoam * (0.55 + 0.45 * lacyNoise), 0.0, 0.92);
      vec3 litFoam = vec3(0.92, 0.96, 0.98) * (uSkyColor * 0.34 + uSunColor * 0.54 + vec3(0.22));
      vec3 foamCol = mix(litFoam, vec3(0.46, 0.60, 0.76), uNightFactor * 0.72);
      waterSurfaceCol = mix(waterSurfaceCol, foamCol, totalFoam);
    }

    // Smooth shoreline feathering & depth-based alpha
    float shoreFeather = uHasOpaqueCopy > 0.5
      ? smoothstep(0.005, 0.14, verticalDepth)
      : smoothstep(0.02, 0.22, sdfClear);
    vec3 foggedSurface = applyPaintedFog(waterSurfaceCol, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);

    if (uHasOpaqueCopy > 0.5) {
      vec3 composite = mix(origScene, foggedSurface, shoreFeather);
      gl_FragColor = vec4(composite, shoreFeather > 0.004 ? 1.0 : 0.0);
    } else {
      gl_FragColor = vec4(foggedSurface, clamp(shoreFeather * (0.76 + fresnel * 0.2), 0.0, 0.95));
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  float flowMag = 1.0;
  if (uIsWaterfall < 0.5 && uUseFlowMap > 0.5) {
    vec2 mapUv = clamp((vWorldPos.xz - uFlowBounds.xy) * uFlowBounds.zw, vec2(0.0), vec2(1.0));
    vec4 flowSample = texture2D(tFlowSdfMap, mapUv);
    vec2 flowDir = flowSample.rg * 2.0 - 1.0;
    float dirLen = length(flowDir);
    flowDir = dirLen > 0.05 ? flowDir / dirLen : vec2(0.0, 1.0);
    flowMag = mix(0.28, 1.25, flowSample.b);
    float cycleTime = uTime * 0.42 * uFlowSpeed * flowMag;
    float phase0 = fract(cycleTime);
    float phase1 = fract(cycleTime + 0.5);
    float blend = abs(phase0 * 2.0 - 1.0);
    vec2 uvBase = vWorldPos.xz * 0.095;
    vec3 s0 = texture2D(uImpastoMap, uvBase - flowDir * phase0 * 1.45).rgb;
    vec3 s1 = texture2D(uImpastoMap, uvBase - flowDir * phase1 * 1.45 + vec2(0.37, 0.71)).rgb;
    vec3 strokeA = mix(s0, s1, blend);
    vec2 uvFine = uvBase * 1.75;
    vec3 sb0 = texture2D(uImpastoMap, uvFine - flowDir * phase0 * 2.1 + vec2(0.19, -0.43)).rgb;
    vec3 sb1 = texture2D(uImpastoMap, uvFine - flowDir * phase1 * 2.1 + vec2(0.61, 0.13)).rgb;
    vec3 strokeB = mix(sb0, sb1, blend);

    vec3 deepWater = mix(vec3(0.08, 0.30, 0.46), vec3(0.05, 0.12, 0.28), uNightFactor);
    vec3 shallowWater = mix(vec3(0.19, 0.62, 0.68), vec3(0.13, 0.32, 0.50), uNightFactor);
    float depthMix = smoothstep(0.24, 0.80, strokeA.r * 0.58 + strokeB.g * 0.42 + vWaveHeight * 2.2);
    vec3 waterCol = mix(deepWater, shallowWater, depthMix);

    float causticA = vnoise2(vWorldPos.xz * 0.95 - flowDir * uTime * 0.36 * uFlowSpeed * flowMag);
    float causticB = vnoise2(vWorldPos.xz * 1.65 + vec2(-flowDir.y, flowDir.x) * uTime * 0.28);
    float causticNet = smoothstep(0.68, 0.95, 1.0 - abs(causticA - causticB));
    waterCol += mix(vec3(0.22, 0.72, 0.76), vec3(0.35, 0.58, 0.88), uNightFactor) * causticNet * 0.28;

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 waveN = normalize(vWaveNormal + vec3((strokeA.r - 0.5) * 0.28, 0.0, (strokeB.b - 0.5) * 0.28));
    float fresnel = pow(1.0 - max(dot(viewDir, waveN), 0.0), 2.4);
    waterCol = mix(waterCol, mix(uSkyColor, uSunGlowColor, 0.36), clamp(fresnel * 0.65, 0.0, 0.85));

    vec3 halfVec = normalize(uSunDir + viewDir);
    float spec = pow(max(dot(waveN, halfVec), 0.0), 36.0);
    float sparkle = smoothstep(0.46, 0.80, strokeB.b) * smoothstep(0.06, 0.36, spec);
    waterCol += uSunColor * (sparkle * 1.05 + spec * 0.24);

    float crestFoam = smoothstep(0.025, 0.075, vWaveHeight) * 0.42;
    float foamMask = smoothstep(0.72, 0.89, strokeA.b * 0.52 + strokeB.r * 0.52) + crestFoam;
    vec3 foamColor = mix(vec3(0.95, 0.98, 0.99), vec3(0.65, 0.85, 0.95), uNightFactor * 0.65);
    waterCol = mix(waterCol, foamColor, clamp(foamMask, 0.0, 0.90));

    vec3 finalCol = applyPaintedFog(waterCol, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);
    float alpha = clamp(0.84 + fresnel * 0.10, 0.0, 0.95);
    gl_FragColor = vec4(finalCol, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  flowUv = uIsWaterfall > 0.5
    ? vec2(vUv.x * 2.2, vUv.y * 3.0 - uTime * 1.45)
    : flowUv;

  vec3 strokeA = texture2D(uImpastoMap, flowUv).rgb;
  vec3 strokeB = texture2D(uImpastoMap, flowUv * 1.75 + vec2(uTime * 0.05, -uTime * (0.08 + uFlowSpeed * 0.04))).rgb;

  // Deep cerulean-teal pond base blended with turquoise shallows and soft submerged caustics
  vec3 deepWater = mix(vec3(0.08, 0.30, 0.46), vec3(0.05, 0.12, 0.28), uNightFactor);
  vec3 shallowWater = mix(vec3(0.19, 0.62, 0.68), vec3(0.13, 0.32, 0.50), uNightFactor);
  float depthMix = smoothstep(0.24, 0.80, strokeA.r * 0.58 + strokeB.g * 0.42 + vWaveHeight * 2.2);
  vec3 waterCol = mix(deepWater, shallowWater, depthMix);

  float causticA = vnoise2(vWorldPos.xz * 0.95 + vec2(uTime * 0.35, -uTime * 0.28 * uFlowSpeed));
  float causticB = vnoise2(vWorldPos.xz * 1.65 - vec2(uTime * 0.28, uTime * 0.32));
  float causticNet = smoothstep(0.68, 0.95, 1.0 - abs(causticA - causticB));
  waterCol += mix(vec3(0.22, 0.72, 0.76), vec3(0.35, 0.58, 0.88), uNightFactor) * causticNet * 0.28;

  // Combine 3D wave normal with painted impasto ripple normal for real sun & sky reflections
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 waveN = normalize(vWaveNormal + vec3((strokeA.r - 0.5) * 0.28, 0.0, (strokeB.b - 0.5) * 0.28));
  float fresnel = pow(1.0 - max(dot(viewDir, waveN), 0.0), 2.4);
  waterCol = mix(waterCol, mix(uSkyColor, uSunGlowColor, 0.36), clamp(fresnel * 0.65, 0.0, 0.85));

  // Crisp Monet horizontal brush-dab sun & moonlight sparkle highlights
  vec3 halfVec = normalize(uSunDir + viewDir);
  float spec = pow(max(dot(waveN, halfVec), 0.0), 36.0);
  float sparkle = smoothstep(0.46, 0.80, strokeB.b) * smoothstep(0.06, 0.36, spec);
  waterCol += uSunColor * (sparkle * 1.05 + spec * 0.24);

  // Creamy white-turquoise painted foam ribbons & crest foam
  float crestFoam = smoothstep(0.025, 0.075, vWaveHeight) * 0.42;
  float foamMask = uIsWaterfall > 0.5
    ? smoothstep(0.32, 0.72, strokeA.r * 0.7 + strokeB.b * 0.5) + smoothstep(0.75, 1.0, vUv.y) * 0.5
    : smoothstep(0.72, 0.89, strokeA.b * 0.52 + strokeB.r * 0.52) + crestFoam;

  vec3 foamColor = mix(vec3(0.95, 0.98, 0.99), vec3(0.65, 0.85, 0.95), uNightFactor * 0.65);
  waterCol = mix(waterCol, foamColor, clamp(foamMask, 0.0, 0.90));

  vec3 finalCol = applyPaintedFog(waterCol, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);
  float alpha = uIsWaterfall > 0.5 ? mix(0.74, 0.96, clamp(foamMask, 0.0, 1.0)) : clamp(0.84 + fresnel * 0.10, 0.0, 0.95);
  gl_FragColor = vec4(finalCol, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
