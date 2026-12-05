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

void main() {
  vUv = uv;
  vec3 pos = position;

  if (uIsWaterfall < 0.5) {
    float p1 = pos.x * 0.58 + uTime * (1.9 + uFlowSpeed * 0.35);
    float p2 = pos.z * 0.48 - uTime * (1.45 + uFlowSpeed * 0.55);
    float p3 = (pos.x * 0.35 + pos.z * 0.72) - uTime * 2.4;
    float wave = sin(p1) * 0.036 + cos(p2) * 0.032 + sin(p3) * 0.018;
    float dwDx = cos(p1) * 0.58 * 0.036 + cos(p3) * 0.35 * 0.018;
    float dwDz = -sin(p2) * 0.48 * 0.032 + cos(p3) * 0.72 * 0.018;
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
  vWorldPos = worldPosition.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

export const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uImpastoMap;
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

${PAINTERLY_COMMON_GLSL}

void main() {
  vec2 flowUv = uIsWaterfall > 0.5
    ? vec2(vUv.x * 2.2, vUv.y * 3.0 - uTime * 1.45)
    : vec2(vWorldPos.x * 0.085, vWorldPos.z * 0.085 - uTime * 0.16 * uFlowSpeed);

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
