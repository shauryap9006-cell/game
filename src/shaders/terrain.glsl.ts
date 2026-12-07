import { PAINTERLY_COMMON_GLSL } from './painterlyChunks';

export const TERRAIN_VERTEX_SHADER = /* glsl */ `
attribute vec4 aBiome;    // x=meadow, y=emerald, z=autumn, w=mystical
attribute vec4 aBiomeExt; // x=lavender, y=highland, z=sakura, w=reserved
attribute vec4 aMasks;    // x=path, y=stream, z=leafLitter, w=rockiness

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vBiome;
varying vec4 vBiomeExt;
varying vec4 vMasks;

void main() {
  vBiome = aBiome;
  vBiomeExt = aBiomeExt;
  vMasks = aMasks;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

export const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uImpastoMap;
uniform sampler2D uBarkMap;
uniform sampler2D uBrushDerivMap;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShadowTint;
uniform vec3 uSkyColor;
uniform vec3 uFogColor;
uniform vec3 uSunGlowColor;
uniform float uFogDensity;
uniform float uNightFactor;
uniform float uShimmerStrength;
uniform vec2 uWindDir;
uniform vec3 uHeroPos;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vBiome;
varying vec4 vBiomeExt;
varying vec4 vMasks;

${PAINTERLY_COMMON_GLSL}

// World-space triplanar brush-stroke sample aligned to terrain hillside contours
vec3 sampleContourBrush(sampler2D tex, vec3 p, vec3 n, float scale, vec2 shimmer) {
  vec3 blend = abs(n);
  blend = pow(blend, vec3(3.0));
  blend /= (blend.x + blend.y + blend.z + 0.0001);
  #ifdef USE_BAKED_DERIV
    vec3 acc = vec3(0.0);
    if (blend.x > 0.001) acc += texture2D(tex, p.zy * scale + shimmer).rgb * blend.x;
    if (blend.y > 0.001) {
      vec2 contourUv = vec2(p.x * 0.86 + p.z * 0.51, p.z * 0.86 - p.x * 0.51) * scale + shimmer;
      acc += texture2D(tex, contourUv).rgb * blend.y;
    }
    if (blend.z > 0.001) acc += texture2D(tex, p.xy * scale + shimmer).rgb * blend.z;
    return acc;
  #else
    vec2 contourUv = vec2(p.x * 0.86 + p.z * 0.51, p.z * 0.86 - p.x * 0.51) * scale + shimmer;
    vec3 cx = texture2D(tex, p.zy * scale + shimmer).rgb;
    vec3 cy = texture2D(tex, contourUv).rgb;
    vec3 cz = texture2D(tex, p.xy * scale + shimmer).rgb;
    return cx * blend.x + cy * blend.y + cz * blend.z;
  #endif
}

#ifdef USE_BAKED_DERIV
vec2 sampleContourBakedGrad(
  sampler2D derivTex,
  vec3 p,
  vec3 n,
  float scale,
  vec2 shimmer,
  vec3 T,
  vec3 B,
  float eps
) {
  vec3 blend = pow(abs(n), vec3(3.0));
  blend /= (blend.x + blend.y + blend.z + 0.0001);
  float scaleFactor = (eps * scale) / 0.032;
  vec2 outDiff = vec2(0.0);
  if (blend.x > 0.001) {
    vec2 g = texture2D(derivTex, p.zy * scale + shimmer).rg * (255.0 / 127.0) - (128.0 / 127.0);
    outDiff.x += blend.x * (g.x * T.z + g.y * T.y);
    outDiff.y += blend.x * (g.x * B.z + g.y * B.y);
  }
  if (blend.y > 0.001) {
    vec2 contourUv = vec2(p.x * 0.86 + p.z * 0.51, p.z * 0.86 - p.x * 0.51) * scale + shimmer;
    vec2 g = texture2D(derivTex, contourUv).rg * (255.0 / 127.0) - (128.0 / 127.0);
    float dTu = T.x * 0.86 + T.z * 0.51;
    float dTv = T.z * 0.86 - T.x * 0.51;
    float dBu = B.x * 0.86 + B.z * 0.51;
    float dBv = B.z * 0.86 - B.x * 0.51;
    outDiff.x += blend.y * (g.x * dTu + g.y * dTv);
    outDiff.y += blend.y * (g.x * dBu + g.y * dBv);
  }
  if (blend.z > 0.001) {
    vec2 g = texture2D(derivTex, p.xy * scale + shimmer).rg * (255.0 / 127.0) - (128.0 / 127.0);
    outDiff.x += blend.z * (g.x * T.x + g.y * T.y);
    outDiff.y += blend.z * (g.x * B.x + g.y * B.y);
  }
  return outDiff * scaleFactor;
}
#endif

void main() {
  vec3 N = normalize(vWorldNormal);
  float slope = 1.0 - clamp(N.y, 0.0, 1.0);

  float shimmerWave = sin(uTime * 0.45 + vWorldPos.x * 0.08 + vWorldPos.z * 0.06);
  vec2 shimmerUv = vec2(shimmerWave, cos(uTime * 0.38 + vWorldPos.z * 0.07)) * 0.0045 * uShimmerStrength;

  vec3 broadStroke = sampleContourBrush(uImpastoMap, vWorldPos, N, 0.075, shimmerUv);
  vec3 fineStroke = sampleContourBrush(uImpastoMap, vWorldPos, N, 0.24, -shimmerUv * 1.3);
  vec3 rockSmear = sampleContourBrush(uBarkMap, vWorldPos, N, 0.11, shimmerUv * 0.6);

  float brushHeight = mix(broadStroke.r, fineStroke.r, 0.48);
  float strokeJitter = (broadStroke.g - 0.5) * 0.62 + (fineStroke.g - 0.5) * 0.38;
  float brushRidge = max(broadStroke.b, fineStroke.b);

  // 7 vibrant hand-mixed painterly biome palettes
  vec3 meadowBase = mix(vec3(0.46, 0.70, 0.23), vec3(0.78, 0.80, 0.29), smoothstep(0.24, 0.76, broadStroke.g));
  vec3 emeraldBase = mix(vec3(0.16, 0.46, 0.26), vec3(0.30, 0.60, 0.33), smoothstep(0.24, 0.76, broadStroke.g));
  vec3 autumnBase = mix(vec3(0.72, 0.41, 0.17), vec3(0.88, 0.60, 0.22), smoothstep(0.22, 0.78, fineStroke.g));
  vec3 mysticalBase = mix(vec3(0.22, 0.32, 0.58), vec3(0.35, 0.50, 0.64), smoothstep(0.24, 0.78, broadStroke.g));
  vec3 lavenderBase = mix(vec3(0.38, 0.31, 0.60), vec3(0.62, 0.47, 0.76), smoothstep(0.24, 0.78, fineStroke.g));
  vec3 highlandBase = mix(vec3(0.34, 0.46, 0.38), vec3(0.56, 0.62, 0.50), smoothstep(0.22, 0.76, broadStroke.g));
  vec3 sakuraBase = mix(vec3(0.42, 0.64, 0.36), vec3(0.78, 0.62, 0.66), smoothstep(0.28, 0.76, fineStroke.g));

  vec3 groundCol =
    meadowBase * vBiome.x +
    emeraldBase * vBiome.y +
    autumnBase * vBiome.z +
    mysticalBase * vBiome.w +
    lavenderBase * vBiomeExt.x +
    highlandBase * vBiomeExt.y +
    sakuraBase * vBiomeExt.z;

  // Fallen leaf / blossom petal litter carpet
  vec3 leafCarpet = mix(vec3(0.82, 0.34, 0.16), vec3(0.94, 0.70, 0.22), fineStroke.g);
  leafCarpet = mix(leafCarpet, vec3(0.65, 0.28, 0.62), vBiome.w * 0.65);
  leafCarpet = mix(leafCarpet, vec3(0.94, 0.64, 0.78), vBiomeExt.z * 0.72);
  float leafBlend = smoothstep(0.22, 0.74, vMasks.z + (fineStroke.r - 0.5) * 0.32);
  groundCol = mix(groundCol, leafCarpet, leafBlend * 0.78);

  // Sun-baked ochre dirt footpath with painted pebble & edge flecks
  vec3 dirtDark = vec3(0.58, 0.43, 0.27);
  vec3 dirtLight = vec3(0.78, 0.64, 0.43);
  vec3 dirtCol = mix(dirtDark, dirtLight, smoothstep(0.26, 0.78, broadStroke.r * 0.55 + fineStroke.g * 0.45));
  float pebbleDabs = smoothstep(0.66, 0.86, fineStroke.b) * smoothstep(0.25, 0.75, vMasks.x);
  dirtCol = mix(dirtCol, vec3(0.86, 0.76, 0.58), pebbleDabs * 0.45);
  float pathEdge = smoothstep(0.32, 0.80, vMasks.x + (broadStroke.r - 0.5) * 0.24);
  groundCol = mix(groundCol, dirtCol, pathEdge);

  // Rock strata crevices & damp mossy crevices on steep cliffs + snowy alpine crown above y=26
  float rockMask = clamp(vMasks.w + smoothstep(0.16, 0.40, slope) * 1.18, 0.0, 1.0);
  float strata = sin(vWorldPos.y * 1.85 + broadStroke.r * 3.8 + vWorldPos.x * 0.08) * 0.5 + 0.5;
  vec3 rockDark = vec3(0.30, 0.33, 0.43);
  vec3 rockWarm = vec3(0.60, 0.56, 0.52);
  vec3 rockCol = mix(rockDark, rockWarm, rockSmear.r * 0.72 + strata * 0.28);
  rockCol *= mix(0.82, 1.10, smoothstep(0.2, 0.85, strata));
  vec3 mossCol = vec3(0.28, 0.58, 0.30);
  rockCol = mix(rockCol, mossCol, smoothstep(0.56, 0.85, N.y) * smoothstep(0.34, 0.70, broadStroke.g));
  float snowCap = smoothstep(26.0, 38.0, vWorldPos.y + (broadStroke.r - 0.5) * 5.0) * smoothstep(0.45, 0.78, N.y);
  rockCol = mix(rockCol, vec3(0.90, 0.93, 0.98), snowCap * 0.86);
  groundCol = mix(groundCol, rockCol, smoothstep(0.24, 0.66, rockMask));

  // Wet streambank darkening & damp mineral pebble glint near Mirror Lake / Creek
  float wetShore = smoothstep(0.15, 0.72, vMasks.y);
  vec3 shoreCol = mix(vec3(0.44, 0.39, 0.30), vec3(0.20, 0.31, 0.34), wetShore);
  groundCol = mix(groundCol, shoreCol, wetShore * 0.84);

  float porosityWet = 0.0;
  #ifdef USE_WATER_WETNESS
    float heightAboveWater = vWorldPos.y - (-1.15);
    float bankHeightWet = 1.0 - smoothstep(-0.08, 0.45, heightAboveWater);
    vec2 fallsOff = vWorldPos.xz - vec2(48.5, -23.5);
    float fallsSprayWet = exp(-dot(fallsOff, fallsOff) / 95.0) * smoothstep(9.5, 0.5, max(0.0, heightAboveWater));
    float bankFactor = clamp(smoothstep(0.02, 0.30, vMasks.y) + step(heightAboveWater, 0.04) * 0.7, 0.0, 1.0);
    porosityWet = clamp(max(bankHeightWet * (0.42 + 0.58 * bankFactor), fallsSprayWet * 0.88), 0.0, 1.0);
    groundCol *= mix(1.0, 0.50, porosityWet);
    groundCol = mix(groundCol, groundCol * vec3(0.76, 0.90, 0.82), porosityWet * 0.28);
  #endif

  // Fine continuous procedural soil/mineral grain for close-up HD crispness without repeating noise blocks
  float microSoil = vnoise2(vWorldPos.xz * 3.8) * 0.65 + vnoise2(vWorldPos.xz * 9.5) * 0.35;
  groundCol *= mix(0.95, 1.05, microSoil);
  groundCol = shiftHueValue(groundCol, strokeJitter * 0.09, strokeJitter * 0.13);

  // Smooth tangent-space contour central differences (eliminates 2x2 hardware dFdx/dFdy quad speckling)
  vec3 terrT, terrB;
  computeOrthoBasis(N, terrT, terrB);
  float terrEps = 0.16;
  float rockRelief = 1.0 + rockMask * 0.55;
  #ifdef USE_BAKED_DERIV
    vec2 dh = sampleContourBakedGrad(uBrushDerivMap, vWorldPos, N, 0.22, -shimmerUv * 1.3, terrT, terrB, terrEps);
    vec3 impastoN = applyTangentSlopeNormal(N, terrT, terrB, dh.x * 2.8 * rockRelief, dh.y * 2.8 * rockRelief, 0.24);
  #else
    float thL = sampleContourBrush(uImpastoMap, vWorldPos - terrT * terrEps, N, 0.22, -shimmerUv * 1.3).r;
    float thR = sampleContourBrush(uImpastoMap, vWorldPos + terrT * terrEps, N, 0.22, -shimmerUv * 1.3).r;
    float thD = sampleContourBrush(uImpastoMap, vWorldPos - terrB * terrEps, N, 0.22, -shimmerUv * 1.3).r;
    float thU = sampleContourBrush(uImpastoMap, vWorldPos + terrB * terrEps, N, 0.22, -shimmerUv * 1.3).r;
    vec3 impastoN = applyTangentSlopeNormal(N, terrT, terrB, (thR - thL) * 2.8 * rockRelief, (thU - thD) * 2.8 * rockRelief, 0.24);
  #endif

  float cloudSun = sampleCloudShadow(vWorldPos.xz, uTime, uWindDir);
  float dapple = vnoise2(vWorldPos.xz * 0.11 + vec2(uTime * 0.06, uTime * 0.04));
  float forestShade = (vBiome.y + vBiome.z * 0.68 + vBiome.w * 0.75 + vBiomeExt.z * 0.5) * (1.0 - pathEdge * 0.65);
  float ao = cloudSun * (1.0 - forestShade * smoothstep(0.35, 0.75, dapple) * 0.22);

  float heroDist = length(vWorldPos.xz - uHeroPos.xz);
  float heroContact = 1.0 - (1.0 - smoothstep(0.35, 1.45, heroDist)) * 0.34 * smoothstep(2.4, 0.0, abs(vWorldPos.y - uHeroPos.y));
  ao *= heroContact;

  vec3 lit = applyPainterlyLighting(
    groundCol,
    impastoN,
    vWorldPos,
    uSunDir,
    uSunColor,
    uShadowTint,
    uSkyColor,
    uSunGlowColor,
    brushHeight,
    max(brushRidge, max(wetShore, porosityWet) * 0.65),
    mix(0.18, 0.44, max(wetShore, porosityWet)),
    ao
  );

  #ifdef USE_WATER_WETNESS
    if (porosityWet > 0.01 && vWorldPos.y > -1.16) {
      vec3 wetV = normalize(cameraPosition - vWorldPos);
      vec3 wetH = normalize(uSunDir + wetV);
      float wetF = 0.04 + 0.96 * pow(1.0 - max(dot(wetV, impastoN), 0.0), 5.0);
      float wetSpec = pow(max(dot(impastoN, wetH), 0.0), mix(22.0, 68.0, porosityWet));
      lit += (uSunColor * wetSpec * 0.58 + uSkyColor * wetF * 0.24) * porosityWet * smoothstep(-0.08, 0.06, vWorldPos.y - (-1.15));
    }
  #endif

  // Mystical glade & Lavender fairy bioluminescence at twilight/night
  float bioMask = (vBiome.w + vBiomeExt.x * 0.45) * uNightFactor * smoothstep(0.56, 0.82, fineStroke.b);
  lit += mix(vec3(0.18, 0.90, 0.80), vec3(0.68, 0.48, 0.96), vBiomeExt.x) * bioMask * 0.62;

  vec3 finalCol = applyPaintedFog(lit, vWorldPos, uFogColor, uSunDir, uSunGlowColor, uFogDensity, uTime);
  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
