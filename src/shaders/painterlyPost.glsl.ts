/**
 * Full-Screen Painterly Post-Processing Shaders:
 *
 * 1. PainterlyPostShader (Hardware WebGL):
 *    - Structure-tensor Anisotropic Kuwahara filter (aligns oil brush facets along contours/edges
 *      instead of axis-aligned squares, with smooth variance weighting)
 *    - Depth + Luminance hand-drawn wobbly Sobel outlines (broken naturally by brush grain)
 *    - Cold-press cotton canvas paper texture multiply overlay
 *    - Painterly color grading (lifted warm-indigo blacks, rich saturated mids, soft vignette)
 *
 * 2. SoftwarePainterlyShader (Headless / Software WebGL fast parity path):
 *    - Runs Depth + Luma Sobel ink accents, cotton paper grain, lifted shadows & vignette
 *      without the multi-tap Kuwahara loop so software rendering remains responsive.
 */

export const PainterlyPostShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uPaperMap: { value: null },
    uImpastoMap: { value: null },
    uResolution: { value: null },
    uCameraNear: { value: 0.15 },
    uCameraFar: { value: 420.0 },
    uTime: { value: 0 },
    uIntensity: { value: 0.62 },
    uUnderWater: { value: 0 },
    uUnderWaterDepth: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform sampler2D uPaperMap;
    uniform sampler2D uImpastoMap;
    uniform vec2 uResolution;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uTime;
    uniform float uIntensity;
    uniform float uUnderWater;
    uniform float uUnderWaterDepth;

    varying vec2 vUv;

    vec3 applyUnderwaterGrade(vec3 col, vec2 uv, float linearZ, float uwFactor, float uwDepth, float timeSec, sampler2D impastoTex) {
      vec3 sigmaUw = vec3(0.24, 0.072, 0.044);
      vec3 uwTrans = exp(-sigmaUw * clamp(linearZ, 0.0, 26.0));
      vec3 uwScatter = mix(vec3(0.035, 0.22, 0.30), vec3(0.015, 0.11, 0.19), clamp(uwDepth * 0.45, 0.0, 1.0));
      float depthBlend = uwFactor * smoothstep(0.55, 5.2, linearZ);
      vec3 outCol = mix(col, col * uwTrans + uwScatter * (vec3(1.0) - uwTrans), depthBlend);

      // Soft sun-shaft pillars from overhead Snell's window & delicate floating water particulates
      float shaftWave = sin(uv.x * 16.0 - timeSec * 0.55 + uv.y * 2.4) * 0.5 + 0.5;
      float sunRays = pow(shaftWave, 3.0) * smoothstep(0.28, 0.94, uv.y) * smoothstep(0.5, 4.0, linearZ);
      float speck = smoothstep(0.78, 0.96, texture2D(impastoTex, uv * vec2(2.6, 1.6) + vec2(timeSec * 0.018, -timeSec * 0.032)).r);
      outCol += vec3(0.14, 0.42, 0.46) * (sunRays * 0.18 + speck * 0.038 * smoothstep(1.2, 8.0, linearZ)) * uwFactor;
      return outCol;
    }

    float luma(vec3 c) {
      return dot(c, vec3(0.299, 0.587, 0.114));
    }

    float readViewZ(vec2 uv) {
      float z = texture2D(tDepth, clamp(uv, vec2(0.001), vec2(0.999))).x;
      return perspectiveDepthToViewZ(z, uCameraNear, uCameraFar);
    }

    float toneLuma(vec3 c) {
      float l = max(0.0, luma(c));
      return l / (1.0 + l);
    }

    // Structure-tensor Anisotropic Kuwahara oil-paint filter (reuses pre-sampled 3x3 neighborhood)
    vec3 anisotropicKuwahara(
      vec2 uv,
      vec2 texel,
      float radiusScale,
      float tl,
      float t,
      float tr,
      float l,
      float r,
      float bl,
      float b,
      float br
    ) {
      float gx = (-tl - 2.0 * l - bl + tr + 2.0 * r + br) * 0.25;
      float gy = (-tl - 2.0 * t - tr + bl + 2.0 * b + br) * 0.25;

      float gxx = gx * gx;
      float gyy = gy * gy;
      float gxy = gx * gy;

      float trace = gxx + gyy;
      float disc = sqrt(max(0.0, (gxx - gyy) * (gxx - gyy) + 4.0 * gxy * gxy));
      float lambda1 = 0.5 * (trace + disc);
      float lambda2 = 0.5 * (trace - disc);
      float aniso = clamp((lambda1 - lambda2) / max(lambda1 + lambda2, 0.0005), 0.0, 1.0);

      // Eigenvector of smallest variance runs parallel to visual contour
      vec2 tVec = vec2(lambda1 - gxx, -gxy);
      float tLen = length(tVec);
      vec2 tDir = tLen > 1e-5 ? tVec / tLen : vec2(1.0, 0.0);
      vec2 nDir = vec2(-tDir.y, tDir.x);

      vec2 uStep = tDir * texel * radiusScale * (1.0 + aniso * 1.15);
      vec2 vStep = nDir * texel * radiusScale / (1.0 + aniso * 0.42);
      const vec2 uvMin = vec2(0.001);
      const vec2 uvMax = vec2(0.999);

      vec3 m0 = vec3(0.0); vec3 sq0 = vec3(0.0);
      vec3 m1 = vec3(0.0); vec3 sq1 = vec3(0.0);
      vec3 m2 = vec3(0.0); vec3 sq2 = vec3(0.0);
      vec3 m3 = vec3(0.0); vec3 sq3 = vec3(0.0);

      const float invN = 1.0 / 9.0;

      #ifdef USE_OPTIMIZED_KUWAHARA
        for (int j = -2; j <= 2; j++) {
          for (int i = -2; i <= 2; i++) {
            vec3 c = clamp(texture2D(tDiffuse, clamp(uv + float(i) * uStep + float(j) * vStep, uvMin, uvMax)).rgb, vec3(0.0), vec3(16.0));
            vec3 tc = c / (1.0 + max(0.0, luma(c)));
            vec3 tc2 = tc * tc;
            if (i <= 0 && j <= 0) { m0 += c; sq0 += tc2; }
            if (i >= 0 && j <= 0) { m1 += c; sq1 += tc2; }
            if (i >= 0 && j >= 0) { m2 += c; sq2 += tc2; }
            if (i <= 0 && j >= 0) { m3 += c; sq3 += tc2; }
          }
        }
      #else
        for (int j = -2; j <= 0; j++) {
          for (int i = -2; i <= 0; i++) {
            vec3 c = clamp(texture2D(tDiffuse, clamp(uv + float(i) * uStep + float(j) * vStep, uvMin, uvMax)).rgb, vec3(0.0), vec3(16.0));
            vec3 tc = c / (1.0 + max(0.0, luma(c)));
            m0 += c; sq0 += tc * tc;
          }
        }
        for (int j = -2; j <= 0; j++) {
          for (int i = 0; i <= 2; i++) {
            vec3 c = texture2D(tDiffuse, clamp(uv + float(i) * uStep + float(j) * vStep, uvMin, uvMax)).rgb;
            vec3 tc = c / (1.0 + max(0.0, luma(c)));
            m1 += c; sq1 += tc * tc;
          }
        }
        for (int j = 0; j <= 2; j++) {
          for (int i = 0; i <= 2; i++) {
            vec3 c = texture2D(tDiffuse, clamp(uv + float(i) * uStep + float(j) * vStep, uvMin, uvMax)).rgb;
            vec3 tc = c / (1.0 + max(0.0, luma(c)));
            m2 += c; sq2 += tc * tc;
          }
        }
        for (int j = 0; j <= 2; j++) {
          for (int i = -2; i <= 0; i++) {
            vec3 c = texture2D(tDiffuse, clamp(uv + float(i) * uStep + float(j) * vStep, uvMin, uvMax)).rgb;
            vec3 tc = c / (1.0 + max(0.0, luma(c)));
            m3 += c; sq3 += tc * tc;
          }
        }
      #endif

      m0 *= invN; vec3 tm0 = m0 / (1.0 + max(0.0, luma(m0))); vec3 s0 = abs(sq0 * invN - tm0 * tm0);
      m1 *= invN; vec3 tm1 = m1 / (1.0 + max(0.0, luma(m1))); vec3 s1 = abs(sq1 * invN - tm1 * tm1);
      m2 *= invN; vec3 tm2 = m2 / (1.0 + max(0.0, luma(m2))); vec3 s2 = abs(sq2 * invN - tm2 * tm2);
      m3 *= invN; vec3 tm3 = m3 / (1.0 + max(0.0, luma(m3))); vec3 s3 = abs(sq3 * invN - tm3 * tm3);

      float v0 = s0.r + s0.g + s0.b;
      float v1 = s1.r + s1.g + s1.b;
      float v2 = s2.r + s2.g + s2.b;
      float v3 = s3.r + s3.g + s3.b;

      // Smooth inverse-variance weighting avoids mosaic block seams
      float w0 = 1.0 / (0.0008 + v0 * v0 * 240.0);
      float w1 = 1.0 / (0.0008 + v1 * v1 * 240.0);
      float w2 = 1.0 / (0.0008 + v2 * v2 * 240.0);
      float w3 = 1.0 / (0.0008 + v3 * v3 * 240.0);
      float wSum = w0 + w1 + w2 + w3;

      return (m0 * w0 + m1 * w1 + m2 * w2 + m3 * w3) / max(wSum, 1e-4);
    }

    void main() {
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));
      float inten = clamp(uIntensity, 0.0, 1.0);

      float rawCenterZ = -readViewZ(vUv);
      vec2 sampleUv = vUv;
      if (uUnderWater > 0.001) {
        vec2 uwWobble = vec2(
          sin(vUv.y * 21.0 + uTime * 2.2),
          cos(vUv.x * 17.0 - uTime * 1.8)
        ) * 0.0020 * uUnderWater * smoothstep(0.75, 6.5, rawCenterZ);
        sampleUv = clamp(vUv + uwWobble, vec2(0.002), vec2(0.998));
      }

      vec3 original = texture2D(tDiffuse, sampleUv).rgb;
      // Preserve bright HDR bloom sources (orbs, mushrooms, lantern halos, stars)
      float hdrPreserve = smoothstep(0.80, 1.85, luma(original));

      vec3 color = original;
      if (inten > 0.001 && hdrPreserve < 0.999) {
        // Single 3x3 luminance neighborhood shared by structure tensor and Sobel edge check
        float lTL = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2(-1.0,  1.0)).rgb);
        float lT  = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2( 0.0,  1.0)).rgb);
        float lTR = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2( 1.0,  1.0)).rgb);
        float lL  = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2(-1.0,  0.0)).rgb);
        float lR  = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2( 1.0,  0.0)).rgb);
        float lBL = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2(-1.0, -1.0)).rgb);
        float lB  = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2( 0.0, -1.0)).rgb);
        float lBR = toneLuma(texture2D(tDiffuse, sampleUv + texel * vec2( 1.0, -1.0)).rgb);

        vec3 oilPainted = anisotropicKuwahara(
          sampleUv,
          texel,
          0.42 + 0.24 * inten,
          lTL,
          lT,
          lTR,
          lL,
          lR,
          lBL,
          lB,
          lBR
        );

        float gxL = -lTL - 2.0 * lL - lBL + lTR + 2.0 * lR + lBR;
        float gyL = -lTL - 2.0 * lT - lTR + lBL + 2.0 * lB + lBR;
        float lumaEdge = sqrt(gxL * gxL + gyL * gyL);

        float centerZ = -readViewZ(sampleUv);
        float zTL = -readViewZ(sampleUv + texel * vec2(-1.0,  1.0));
        float zTR = -readViewZ(sampleUv + texel * vec2( 1.0,  1.0));
        float zBL = -readViewZ(sampleUv + texel * vec2(-1.0, -1.0));
        float zBR = -readViewZ(sampleUv + texel * vec2( 1.0, -1.0));
        float dDiag = abs(zTL - zBR) + abs(zTR - zBL);
        float depthEdge = clamp(dDiag / max(1.8, centerZ * 0.14), 0.0, 2.0);

        float combinedEdge = max(lumaEdge * 0.85, depthEdge * 1.15);
        float edgePreserve = smoothstep(0.08, 0.28, combinedEdge);
        color = mix(original, oilPainted, inten * 0.22 * (1.0 - edgePreserve * 0.78) * (1.0 - hdrPreserve * 0.80));
      }

      // Fine 512px cotton linen paper weave overlay (gentle warmth, zero coarse grain or dark edge outlines)
      vec2 paperUv = vUv * (uResolution / 512.0) * 0.9;
      vec3 paper = texture2D(uPaperMap, paperUv).rgb;
      color = mix(color, color * mix(vec3(1.0), paper, 0.16), inten * 0.20 * (1.0 - hdrPreserve * 0.75));

      // Painterly color grading: linear-space lifted indigo blacks + gently boosted midtone vibrance
      color = max(color, vec3(0.0));
      float lum = luma(color);
      color = max(mix(vec3(lum), color, 1.0 + 0.16 * inten), vec3(0.0));
      color = max(color, vec3(0.0045, 0.0040, 0.0085) * inten + color * (1.0 - 0.02 * inten));

      // Soft warm-edge gallery vignette
      vec2 vigCoord = (vUv - 0.5) * vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
      float vig = smoothstep(1.20, 0.42, length(vigCoord));
      color *= mix(1.0, 0.85 + 0.15 * vig, 0.50 + 0.25 * inten);

      if (uUnderWater > 0.001) {
        color = applyUnderwaterGrade(color, sampleUv, rawCenterZ, uUnderWater, uUnderWaterDepth, uTime, uImpastoMap);
      }

      gl_FragColor = vec4(clamp(color, vec3(0.0), vec3(16.0)), 1.0);
    }
  `,
};

export const SoftwarePainterlyShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uPaperMap: { value: null },
    uImpastoMap: { value: null },
    uResolution: { value: null },
    uCameraNear: { value: 0.15 },
    uCameraFar: { value: 420.0 },
    uTime: { value: 0 },
    uIntensity: { value: 0.62 },
    uUnderWater: { value: 0 },
    uUnderWaterDepth: { value: 0 },
  },
  vertexShader: PainterlyPostShader.vertexShader,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform sampler2D uPaperMap;
    uniform sampler2D uImpastoMap;
    uniform vec2 uResolution;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uTime;
    uniform float uIntensity;
    uniform float uUnderWater;
    uniform float uUnderWaterDepth;

    varying vec2 vUv;

    float luma(vec3 c) {
      return dot(c, vec3(0.299, 0.587, 0.114));
    }

    float readViewZ(vec2 uv) {
      float z = texture2D(tDepth, clamp(uv, vec2(0.001), vec2(0.999))).x;
      return perspectiveDepthToViewZ(z, uCameraNear, uCameraFar);
    }

    void main() {
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));
      float inten = clamp(uIntensity, 0.0, 1.0);

      vec3 color = texture2D(tDiffuse, vUv).rgb;
      float hdrPreserve = smoothstep(0.85, 1.75, luma(color));

      // Fine 512px cotton linen paper weave overlay (gentle warmth, zero coarse grain or dark edge outlines)
      vec2 paperUv = vUv * (uResolution / 512.0) * 0.9;
      vec3 paper = texture2D(uPaperMap, paperUv).rgb;
      color = mix(color, color * mix(vec3(1.0), paper, 0.16), inten * 0.20 * (1.0 - hdrPreserve * 0.75));

      // Linear-space lifted warm-indigo shadows + midtone vibrance + vignette
      float lum = luma(color);
      color = mix(vec3(lum), color, 1.0 + 0.16 * inten);
      color = max(color, vec3(0.0045, 0.0040, 0.0085) * inten + color * (1.0 - 0.02 * inten));

      vec2 vigCoord = (vUv - 0.5) * vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
      float vig = smoothstep(1.20, 0.42, length(vigCoord));
      color *= mix(1.0, 0.85 + 0.15 * vig, 0.50 + 0.25 * inten);

      if (uUnderWater > 0.001) {
        float linearZ = -readViewZ(vUv);
        vec3 sigmaUw = vec3(0.24, 0.072, 0.044);
        vec3 uwTrans = exp(-sigmaUw * clamp(linearZ, 0.0, 26.0));
        vec3 uwScatter = mix(vec3(0.035, 0.22, 0.30), vec3(0.015, 0.11, 0.19), clamp(uUnderWaterDepth * 0.45, 0.0, 1.0));
        float depthBlend = uUnderWater * smoothstep(0.55, 5.2, linearZ);
        color = mix(color, color * uwTrans + uwScatter * (vec3(1.0) - uwTrans), depthBlend);
      }

      gl_FragColor = vec4(color, 1.0);
    }
  `,
};
