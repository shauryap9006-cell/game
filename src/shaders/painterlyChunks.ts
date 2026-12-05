/**
 * Shared GLSL shader chunks implementing the core painterly aesthetic:
 * - Soft 4-step cel-shaded toon ramp (visible gouache light/shadow planes)
 * - Warm-light / cool-shadow color-temperature shift (never flat muddy black shadows)
 * - Drifting cloud-shadow patches synchronized with the global wind system
 * - Oil-impasto screen-space derivative normal relief & raking specular ridge highlights
 * - Subtle wet-paint shimmer & valley mist height-aware painted fog
 */
export const FAST_NORMAL_MATRIX_GLSL = /* glsl */ `
vec3 computeColInvSq(mat3 m) {
  return 1.0 / max(vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2])), vec3(1e-6));
}

vec3 transformNormalFast(mat3 m, vec3 invSq, vec3 n) {
  return m * (n * invSq);
}
`;

export const PAINTERLY_COMMON_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Shift hue/saturation/value slightly per brush stroke so surfaces look hand-mixed
vec3 shiftHueValue(vec3 col, float hueShift, float valShift) {
  const vec3 k = vec3(0.57735, 0.57735, 0.57735);
  float cosAngle = cos(hueShift);
  vec3 rotated = col * cosAngle + cross(k, col) * sin(hueShift) + k * dot(k, col) * (1.0 - cosAngle);
  return max(vec3(0.0), rotated * (1.0 + valShift));
}

// Soft drifting cloud shadows sweeping across meadows & canopies with global wind
float sampleCloudShadow(vec2 worldXZ, float time, vec2 windDir) {
  vec2 uv1 = worldXZ * 0.015 - windDir * time * 0.032;
  vec2 uv2 = worldXZ * 0.031 - windDir * time * 0.051 + vec2(4.2, -1.7);
  float n = vnoise2(uv1) * 0.65 + vnoise2(uv2) * 0.35;
  return mix(0.76, 1.0, smoothstep(0.36, 0.68, n));
}

// Branchless orthonormal tangent frame around arbitrary unit normal (zero 2x2 quad artifacts)
void computeOrthoBasis(vec3 N, out vec3 T, out vec3 B) {
  vec3 upAxis = abs(N.y) < 0.999 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  T = normalize(cross(upAxis, N));
  B = cross(N, T);
}

// Smooth tangent-space slope perturbation computed from bilinear finite-difference texture taps
vec3 applyTangentSlopeNormal(vec3 N, vec3 T, vec3 B, float dhdt, float dhdb, float strength) {
  vec3 surfGrad = T * dhdt + B * dhdb;
  float gradLen = length(surfGrad);
  if (gradLen > 2.2) {
    surfGrad *= 2.2 / gradLen;
  }
  return normalize(N - surfGrad * strength);
}

// Legacy helper retained as smooth no-op pass-through (avoids 2x2 hardware dFdx/dFdy quad pixelation)
vec3 perturbImpastoNormal(vec3 N, vec3 worldPos, float heightVal, float strength) {
  return normalize(N);
}

// 4-step soft gouache toon ramp: distinct painted value shapes with smooth oil transitions
float painterlyToonRamp(float ndotl, float brushOffset) {
  float x = clamp(ndotl + brushOffset * 0.08, -1.0, 1.0);
  float band1 = smoothstep(-0.20, -0.02, x);
  float band2 = smoothstep(0.14, 0.30, x);
  float band3 = smoothstep(0.50, 0.66, x);
  float band4 = smoothstep(0.78, 0.92, x);
  return 0.24 + band1 * 0.26 + band2 * 0.23 + band3 * 0.16 + band4 * 0.11;
}

// Warm-sunlight / cool-indigo-shadow cel lighting + impasto raking highlight + rim light
vec3 applyPainterlyLighting(
  vec3 albedo,
  vec3 normal,
  vec3 worldPos,
  vec3 sunDir,
  vec3 sunColor,
  vec3 shadowTint,
  vec3 skyColor,
  vec3 rimColor,
  float brushHeight,
  float brushRidge,
  float rimStrength,
  float ao
) {
  float ndotl = dot(normal, sunDir);
  float toon = painterlyToonRamp(ndotl, brushHeight - 0.5);

  // Warm key vs cool painted shadow (deep indigo by night, soft painted slate by day)
  vec3 shadowLit = max(shadowTint, vec3(0.055, 0.068, 0.125));
  vec3 litTint = mix(shadowLit, sunColor, toon);
  vec3 shaded = albedo * litTint;

  // Cool cerulean sky bounce & warm reflected earth bounce in shadowed areas
  float upFactor = clamp(normal.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 hemiBounce = mix(shadowLit * 0.44, skyColor * 0.42, upFactor) * albedo;
  shaded += hemiBounce * (1.0 - toon * 0.48) * 0.50;

  // Thick impasto paint ridge specular glint under dynamic sunlight
  vec3 viewDir = normalize(cameraPosition - worldPos);
  vec3 halfVec = normalize(sunDir + viewDir);
  float spec = pow(max(dot(normal, halfVec), 0.0), 18.0);
  float impastoGlint = smoothstep(0.46, 0.88, brushRidge) * spec * smoothstep(0.10, 0.48, ndotl);
  shaded += sunColor * impastoGlint * 0.26;

  // Stylized Fresnel rim light for glowing painted silhouettes
  float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);
  float sunBack = smoothstep(-0.35, 0.75, dot(-viewDir, sunDir) * 0.5 + 0.5);
  shaded += rimColor * fresnel * rimStrength * (0.48 + 0.52 * sunBack);

  return shaded * mix(0.72, 1.0, ao);
}

// Painted atmospheric sky-bleed fog + soft valley mist pooling near streams
vec3 applyPaintedFog(vec3 color, vec3 worldPos, vec3 fogColor, vec3 sunDir, vec3 sunGlowColor, float fogDensity, float time) {
  float dist = length(cameraPosition - worldPos);
  float heightFade = exp(-max(worldPos.y - 1.5, 0.0) * 0.032);
  float fogAmt = 1.0 - exp(-pow(dist * fogDensity, 1.45));
  fogAmt = clamp(fogAmt * (0.70 + 0.30 * heightFade), 0.0, 0.94);

  // Valley mist gently pools only near low streambeds & distant hollows
  float valleyPool = exp(-max(worldPos.y + 0.8, 0.0) * 0.55) * smoothstep(26.0, 72.0, dist) * 0.16;
  float mistWave = vnoise2(worldPos.xz * 0.02 + vec2(time * 0.03, -time * 0.02));
  fogAmt = clamp(fogAmt + valleyPool + (mistWave - 0.5) * 0.05 * fogAmt, 0.0, 0.94);

  vec3 viewDir = normalize(worldPos - cameraPosition);
  float sunScatter = pow(max(dot(viewDir, sunDir), 0.0), 5.0);
  vec3 finalFog = mix(fogColor, sunGlowColor, sunScatter * 0.42);
  return mix(color, finalFog, fogAmt);
}
`;

export interface SharedPainterlyUniforms {
  uTime: { value: number };
  uSunDir: { value: import('three').Vector3 };
  uSunColor: { value: import('three').Color };
  uShadowTint: { value: import('three').Color };
  uSkyColor: { value: import('three').Color };
  uFogColor: { value: import('three').Color };
  uSunGlowColor: { value: import('three').Color };
  uFogDensity: { value: number };
  uWindDir: { value: import('three').Vector2 };
  uWindStrength: { value: number };
  uHeroPos: { value: import('three').Vector3 };
  uNightFactor: { value: number };
  uShimmerStrength: { value: number };
  uShakePos: { value: import('three').Vector3 };
  uShakeStrength: { value: number };
}
