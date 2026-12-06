import { FAST_NORMAL_MATRIX_GLSL, PAINTERLY_COMMON_GLSL } from './painterlyChunks';

/**
 * Instanced Painted Foliage Cluster Shader:
 * Uses custom spherical canopy normals (aCanopyNormal) so thousands of brushstroke leaf
 * clusters merge into voluminous Studio Ghibli painted tree crowns with sunlit outer tips,
 * lifted cool-teal core shadows, and drifting cloud shadow highlights.
 */
export const FOLIAGE_VERTEX_SHADER = /* glsl */ `
${FAST_NORMAL_MATRIX_GLSL}
attribute vec3 aCanopyNormal;
attribute float aLeafDepth;
attribute float aPhase;

uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform vec3 uHeroPos;
uniform vec3 uShakePos;
uniform float uShakeStrength;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vCanopyNormal;
varying vec3 vGeomNormal;
varying vec3 vInstanceColor;
varying float vLeafDepth;
varying float vPhase;

void main() {
  vUv = uv;
  vLeafDepth = aLeafDepth;
  vPhase = aPhase;

  #ifdef USE_INSTANCING_COLOR
    vInstanceColor = instanceColor;
  #else
    vInstanceColor = vec3(0.32, 0.62, 0.28);
  #endif

  mat4 instModel = modelMatrix * instanceMatrix;
  vec4 worldCenter = instModel * vec4(0.0, 0.0, 0.0, 1.0);

  float gustWave = sin(uTime * 1.7 + dot(worldCenter.xz, uWindDir) * 0.14 + aPhase * 6.2831);
  float flutter = cos(uTime * 3.4 + worldCenter.x * 0.45 + worldCenter.z * 0.35 + uv.x * 3.0);
  float windAmp = (0.14 + aLeafDepth * 0.24) * uWindStrength;

  vec3 localPos = position;
  localPos.x += (gustWave * 0.72 + flutter * 0.28) * windAmp * uWindDir.x;
  localPos.z += (gustWave * 0.72 + flutter * 0.28) * windAmp * uWindDir.y;
  localPos.y += sin(uTime * 2.2 + aPhase * 9.0) * 0.06 * uWindStrength;

  vec4 worldPos = instModel * vec4(localPos, 1.0);

  // Synced trunk wind lean + spring shake tremble when E / sprint triggers nearby tree
  if (uShakeStrength > 0.001) {
    float sDist = length(worldCenter.xz - uShakePos.xz);
    float sMask = 1.0 - smoothstep(2.5, 13.5, sDist);
    if (sMask > 0.001) {
      float rustle = sin(uTime * 28.0 + aPhase * 8.0 + worldCenter.x) * uShakeStrength * sMask;
      worldPos.x += rustle * 0.42;
      worldPos.z += cos(uTime * 25.0 + aPhase * 6.0) * uShakeStrength * sMask * 0.36;
      worldPos.y += abs(rustle) * 0.16;
    }
  }

  vWorldPos = worldPos.xyz;

  mat3 instM3 = mat3(instModel);
  vec3 invSq = computeColInvSq(instM3);
  vec3 windTilt = vec3(uWindDir.x, 0.0, uWindDir.y) * ((gustWave * 0.18 + flutter * 0.08) * uWindStrength);
  vCanopyNormal = normalize(transformNormalFast(instM3, invSq, aCanopyNormal) + windTilt);
  vGeomNormal = normalize(transformNormalFast(instM3, invSq, normal));

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const FOLIAGE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uLeafAtlas;
uniform sampler2D uLeafDerivMap;
uniform float uTime;
uniform vec2 uWindDir;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShadowTint;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform vec3 uSunGlowColor;
uniform float uFogDensity;
uniform float uShimmerStrength;
uniform float uNightFactor;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vCanopyNormal;
varying vec3 vGeomNormal;
varying vec3 vInstanceColor;
varying float vLeafDepth;
varying float vPhase;

${PAINTERLY_COMMON_GLSL}

void main() {
  vec2 uv = vUv + vec2(
    sin(uTime * 0.55 + vPhase * 12.0 + vUv.y * 4.0),
    cos(uTime * 0.48 + vPhase * 9.0 + vUv.x * 4.0)
  ) * 0.007 * uShimmerStrength;

  vec4 tex = texture2D(uLeafAtlas, uv);
  if (tex.a < 0.32) discard;

  vec3 geomN = gl_FrontFacing ? normalize(vGeomNormal) : -normalize(vGeomNormal);
  vec3 N = normalize(mix(normalize(vCanopyNormal), geomN, 0.22));
  vec3 leafT, leafB;
  computeOrthoBasis(N, leafT, leafB);
  #ifdef USE_BAKED_DERIV
    vec2 leafGrad = texture2D(uLeafDerivMap, uv).rg * (255.0 / 127.0) - (128.0 / 127.0);
    N = applyTangentSlopeNormal(N, leafT, leafB, leafGrad.x * 2.4, leafGrad.y * 2.4, 0.16);
  #else
    float hL = texture2D(uLeafAtlas, uv - vec2(0.006, 0.0)).r;
    float hR = texture2D(uLeafAtlas, uv + vec2(0.006, 0.0)).r;
    float hD = texture2D(uLeafAtlas, uv - vec2(0.0, 0.006)).r;
    float hU = texture2D(uLeafAtlas, uv + vec2(0.0, 0.006)).r;
    N = applyTangentSlopeNormal(N, leafT, leafB, (hR - hL) * 2.4, (hU - hD) * 2.4, 0.16);
  #endif

  // Lifted cool-teal inner core -> bright golden-sunlit outer crown tips
  vec3 coreCol = vInstanceColor * vec3(0.68, 0.74, 0.84);
  vec3 tipCol = shiftHueValue(vInstanceColor * 1.20, 0.07, 0.14);
  vec3 baseCol = mix(coreCol, tipCol, clamp(vLeafDepth * 0.82 + (tex.r - 0.5) * 0.45, 0.0, 1.0));
  baseCol *= mix(0.84, 1.18, tex.r);

  float cloudSun = sampleCloudShadow(vWorldPos.xz, uTime, uWindDir);
  float ndotl = dot(N, uSunDir);
  float toon = painterlyToonRamp(ndotl + vLeafDepth * 0.22, tex.g - 0.5);

  vec3 shadowLit = max(uShadowTint * 1.15, vec3(0.28, 0.34, 0.50));
  vec3 litTint = mix(shadowLit, uSunColor * 1.08, toon * mix(0.82, 1.0, cloudSun));
  vec3 color = baseCol * litTint;

  // Warm backlit subsurface translucency through sunlit leaves
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float sss = pow(clamp(dot(-viewDir, uSunDir), 0.0, 1.0), 3.0) * (0.45 + 0.55 * vLeafDepth);
  color += baseCol * uSunGlowColor * sss * 0.62 * cloudSun;

  float fresnel = pow(1.0 - abs(dot(viewDir, N)), 2.5);
  color += uSunGlowColor * fresnel * 0.28 * (1.0 - uNightFactor * 0.6);
  color += baseCol * uSkyColor * clamp(N.y * 0.5 + 0.5, 0.0, 1.0) * 0.24;

  vec3 finalCol = applyPaintedFog(color, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);
  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
