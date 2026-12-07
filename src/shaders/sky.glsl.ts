import { PAINTERLY_COMMON_GLSL } from './painterlyChunks';

/**
 * Painted Sky Dome Shader (Van Gogh / Studio Ghibli gouache sky):
 * - Smooth vertical zenith -> mid -> horizon painted gradient driven by Day/Night cycle
 * - Swirling impasto brush-stroke cloud ribbons that drift with the global wind
 * - Stylized hand-painted sun disc with soft warm aureole + crescent moon & brushed night stars
 */
export const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldDir = normalize(position);
  #ifdef USE_EARLY_Z_SKY
    vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
    gl_Position = clipPos.xyww;
  #else
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  #endif
}
`;

export const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uImpastoMap;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uCloudLightColor;
uniform vec3 uCloudShadowColor;
uniform vec3 uSunDiscColor;
uniform float uNightFactor;
uniform vec2 uWindDir;

varying vec3 vWorldDir;

${PAINTERLY_COMMON_GLSL}

void main() {
  vec3 dir = normalize(vWorldDir);
  float elev = clamp(dir.y, -0.15, 1.0);
  float skyT = smoothstep(-0.04, 0.78, elev);

  // Spherical painterly UV for brushy sky strokes & drifting clouds
  float azim = atan(dir.z, dir.x);
  vec2 skyUv = vec2(azim * 0.45, elev * 1.4);
  vec3 skyBrush = texture2D(uImpastoMap, skyUv * 1.35 + vec2(uTime * 0.004, 0.0)).rgb;

  // Base gradient with subtle impressionist brushstrokes in the paint sky
  vec3 skyCol = mix(uHorizonColor, uZenithColor, pow(skyT, 0.72));
  skyCol = shiftHueValue(skyCol, (skyBrush.g - 0.5) * 0.08, (skyBrush.r - 0.5) * 0.07);

  // Warm atmospheric sun scatter halo around the sun
  float sunDot = dot(dir, normalize(uSunDir));
  float sunHalo = pow(max(sunDot, 0.0), 7.0) * (1.0 - uNightFactor * 0.85);
  float sunCore = smoothstep(0.9965, 0.9988, sunDot) * (1.0 - uNightFactor * 0.9);
  float sunRing = smoothstep(0.985, 0.9965, sunDot) * (1.0 - uNightFactor * 0.85);

  skyCol += uSunDiscColor * sunHalo * 0.48;
  skyCol = mix(skyCol, uSunDiscColor * 1.18, sunRing * 0.45);
  skyCol = mix(skyCol, vec3(1.0, 0.98, 0.88), sunCore);

  // Stylized painted crescent moon opposite the sun at night (carved crescent shadow disc)
  vec3 moonDir = normalize(-uSunDir + vec3(0.0, 0.18, 0.0));
  vec3 moonSide = normalize(cross(moonDir, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.25, 0.0));
  vec3 moonCutDir = normalize(moonDir + moonSide * 0.022 + vec3(0.0, 0.012, 0.0));
  float moonDot = dot(dir, moonDir);
  float moonOuter = smoothstep(0.9974, 0.9985, moonDot);
  float moonCut = smoothstep(0.9976, 0.9986, dot(dir, moonCutDir));
  float moonCrescent = clamp(moonOuter - moonCut * 0.96, 0.0, 1.0) * uNightFactor;
  float moonHalo = pow(max(moonDot, 0.0), 20.0) * uNightFactor;
  skyCol += vec3(0.55, 0.72, 0.98) * moonHalo * 0.62;
  skyCol = mix(skyCol, vec3(0.95, 0.98, 1.0), moonCrescent);

  // Brushed starry night sky + sweeping Van Gogh painted Milky Way river
  if (uNightFactor > 0.02 && elev > 0.02) {
    vec2 starGrid = vec2(azim * 32.0, elev * 48.0);
    vec2 cell = floor(starGrid);
    vec2 local = fract(starGrid) - 0.5;
    float rnd = hash21(cell);
    float starMask = step(0.935, rnd);
    float twinkle = 0.62 + 0.38 * sin(uTime * (2.2 + rnd * 4.5) + rnd * 42.0);
    float dist = length(local);
    float star = smoothstep(0.30, 0.03, dist) * starMask * twinkle * smoothstep(0.02, 0.24, elev);
    vec3 starTint = mix(vec3(0.98, 0.92, 0.72), vec3(0.70, 0.86, 1.0), fract(rnd * 17.3));
    skyCol += starTint * star * uNightFactor * 1.32;

    // Diagonal painted Milky Way gouache ribbon & soft indigo-aqua nebula wash
    vec3 mwAxis = normalize(vec3(0.55, 0.62, -0.56));
    float bandDist = abs(dot(dir, mwAxis));
    float mwBand = (1.0 - smoothstep(0.06, 0.36, bandDist)) * smoothstep(0.05, 0.30, elev);
    float mwSwirl = vnoise2(skyUv * 4.8 + vec2(uTime * 0.008, -uTime * 0.005));
    vec3 mwCol = mix(vec3(0.24, 0.36, 0.72), vec3(0.55, 0.42, 0.82), mwSwirl);
    skyCol += mwCol * mwBand * (0.42 + 0.58 * skyBrush.b) * uNightFactor * 0.58;
  }

  // Painted Ghibli gouache cumulus clouds with 3-octave FBM & warm silver lining
  if (elev > 0.01) {
    vec2 cloudPlane = dir.xz / (elev + 0.22);
    vec2 drift = uWindDir * uTime * 0.028;
    vec2 cUv1 = cloudPlane * 0.22 + drift;
    vec2 cUv2 = cloudPlane * 0.46 + drift * 1.45 + vec2(3.7, -2.1);
    vec2 cUv3 = cloudPlane * 0.92 + drift * 1.9 + vec2(-1.4, 5.2);

    float n1 = vnoise2(cUv1 * 2.2);
    float n2 = vnoise2(cUv2 * 3.1);
    float n3 = vnoise2(cUv3 * 4.4);
    vec3 cloudStroke = texture2D(uImpastoMap, cUv1 * 0.85).rgb;

    float density = n1 * 0.54 + n2 * 0.30 + n3 * 0.16 + (cloudStroke.r - 0.5) * 0.22;
    float cloudMask = smoothstep(0.53, 0.73, density) * smoothstep(0.02, 0.20, elev) * (1.0 - smoothstep(0.75, 0.98, elev) * 0.35);
    float edgeSilver = smoothstep(0.50, 0.58, density) * (1.0 - smoothstep(0.60, 0.74, density));

    // Painted top-light vs cool underside on cloud puffs
    float puffLight = smoothstep(0.42, 0.78, n2 * 0.7 + n3 * 0.3 + (cloudStroke.b - 0.45) * 0.35 + max(sunDot, 0.0) * 0.24);
    vec3 cloudCol = mix(uCloudShadowColor, uCloudLightColor, puffLight);
    cloudCol += uSunDiscColor * (pow(max(sunDot, 0.0), 4.5) * 0.32 + edgeSilver * 0.22) * (1.0 - uNightFactor);

    skyCol = mix(skyCol, cloudCol, cloudMask * 0.90);
  }

  // Soft horizon bleed band so terrain fog meets sky seamlessly
  float horizonBand = 1.0 - smoothstep(-0.02, 0.14, elev);
  skyCol = mix(skyCol, uHorizonColor, horizonBand * 0.65);

  gl_FragColor = vec4(skyCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
