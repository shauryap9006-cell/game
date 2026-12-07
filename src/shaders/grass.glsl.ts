import { FAST_NORMAL_MATRIX_GLSL, PAINTERLY_COMMON_GLSL } from './painterlyChunks';

/**
 * GPU-driven swaying painterly grass & undergrowth blade shader:
 * - Coordinated with the global wind vector + travelling meadow gust waves
 * - Gently parts away from Lyra's boots as she walks or sprints
 * - Seamless ground-matched root tint + brush fiber streaks + golden sunlit gust sheen
 */
export const GRASS_VERTEX_SHADER = /* glsl */ `
${FAST_NORMAL_MATRIX_GLSL}
attribute float aPhase;

uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform vec3 uHeroPos;

varying float vHeightT;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vInstanceColor;
varying float vPhase;
varying float vGustWave;

void main() {
  vUv = uv;
  vHeightT = clamp(uv.y, 0.0, 1.0);
  vPhase = aPhase;

  #ifdef USE_INSTANCING_COLOR
    vInstanceColor = instanceColor;
  #else
    vInstanceColor = vec3(0.48, 0.74, 0.28);
  #endif

  mat4 instModel = modelMatrix * instanceMatrix;
  vec4 instOrigin = instModel * vec4(0.0, 0.0, 0.0, 1.0);
  vec3 pos = position;

  float bendWeight = vHeightT * vHeightT;
  float wavePhase = dot(instOrigin.xz, uWindDir) * 0.17 - uTime * (1.88 + uWindStrength * 0.72) + aPhase * 6.2831;
  float primaryWave = sin(wavePhase) * 0.66 + sin(wavePhase * 2.15 + 1.3) * 0.34;
  float tipFlutter = sin(uTime * 4.6 + aPhase * 12.56 + pos.x * 11.0) * 0.034 * uWindStrength;
  vGustWave = primaryWave * 0.5 + 0.5;
  float gustAmt = ((0.14 + 0.19 * primaryWave) * uWindStrength + tipFlutter) * bendWeight;

  vec4 worldPos = instModel * vec4(pos, 1.0);
  worldPos.x += uWindDir.x * gustAmt;
  worldPos.z += uWindDir.y * gustAmt;
  worldPos.y -= abs(gustAmt) * 0.13;

  // Hero boot parting
  vec2 toBlade = worldPos.xz - uHeroPos.xz;
  float heroDist = length(toBlade);
  float pushMask = (1.0 - smoothstep(0.24, 1.50, heroDist)) * smoothstep(2.2, 0.0, abs(instOrigin.y - uHeroPos.y));
  if (pushMask > 0.001) {
    vec2 pushDir = toBlade / max(heroDist, 0.01);
    worldPos.xz += pushDir * pushMask * 0.34 * bendWeight;
    worldPos.y -= pushMask * 0.20 * bendWeight;
  }

  mat3 instM3 = mat3(instModel);
  vec3 baseNormal = normalize(transformNormalFast(instM3, computeColInvSq(instM3), normal));
  vec3 windTilt = vec3(uWindDir.x, 0.35, uWindDir.y) * (gustAmt * 0.85);
  vec3 nSum = baseNormal + windTilt;
  vWorldNormal = dot(nSum, nSum) > 1e-5 ? normalize(nSum) : vec3(0.0, 1.0, 0.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const GRASS_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uGrassMap;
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

varying float vHeightT;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vInstanceColor;
varying float vPhase;
varying float vGustWave;

${PAINTERLY_COMMON_GLSL}

void main() {
  // Natural root-to-tip botanical meadow grass shading with root AO, crisp midrib vein & silky tip translucency
  float fiber = texture2D(uGrassMap, vec2(vUv.x * 1.4 + vPhase, vHeightT)).r;
  float midrib = 1.0 - abs(vUv.x - 0.5) * 0.18;
  float rootAo = smoothstep(0.0, 0.42, vHeightT);
  vec3 rootCol = vInstanceColor * vec3(0.58, 0.65, 0.54);
  vec3 midCol = vInstanceColor * 1.02;
  vec3 tipCol = shiftHueValue(vInstanceColor * 1.18, 0.035, 0.09);
  vec3 baseCol = mix(rootCol, midCol, rootAo);
  baseCol = mix(baseCol, tipCol, smoothstep(0.40, 0.96, vHeightT));
  baseCol *= mix(0.93, 1.07, fiber) * midrib * mix(0.84, 1.03, rootAo);

  // Smooth upward-blended meadow dome normal so thin blades integrate naturally with sunlit terrain
  vec3 safeWN = dot(vWorldNormal, vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
  vec3 bladeN = gl_FrontFacing ? safeWN : -safeWN;
  vec3 domeN = normalize(mix(vec3(0.0, 1.0, 0.0), bladeN, 0.28));
  float cloudSun = sampleCloudShadow(vWorldPos.xz, uTime, uWindDir);
  float ndotl = dot(domeN, uSunDir);
  float sunDiff = smoothstep(-0.32, 0.85, mix(ndotl * 0.55 + 0.35, max(ndotl, 0.48), vHeightT));
  vec3 shadowLit = max(uShadowTint, vec3(0.07, 0.08, 0.13));
  vec3 color = baseCol * mix(shadowLit, uSunColor * 1.03, sunDiff) * mix(0.80, 1.0, cloudSun);

  // Sweeping wind-gust sun shimmer + translucent blade backlighting
  float windSheen = smoothstep(0.35, 0.95, vGustWave) * vHeightT * 0.18 * cloudSun * (1.0 - uNightFactor * 0.75);
  color += uSunGlowColor * windSheen;

  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float tipDot = max(1e-4, clamp(dot(-viewDir, uSunDir), 0.0, 1.0));
  float tipGlow = pow(tipDot, 2.8) * vHeightT * mix(0.50, 1.0, vHeightT);
  color += mix(uSunGlowColor, baseCol * 1.35, 0.38) * tipGlow * 0.32 * (1.0 - uNightFactor * 0.7);
  color += baseCol * uSkyColor * 0.18;

  vec3 finalCol = max(applyPaintedFog(color, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime), vec3(0.0));
  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
