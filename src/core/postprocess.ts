import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { PainterlyPostShader, SoftwarePainterlyShader } from '../shaders/painterlyPost.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { PERF_FLAGS } from './perfFlags';
import { QualityPreset } from './types';

function createDepthRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
  const depthTexture = new THREE.DepthTexture(Math.max(1, width), Math.max(1, height));
  depthTexture.format = THREE.DepthFormat;
  depthTexture.type = THREE.UnsignedIntType;
  const rt = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
    type: THREE.HalfFloatType,
    depthBuffer: true,
  });
  rt.depthTexture = depthTexture;
  return rt;
}

/**
 * Painterly Post-Processing Pipeline:
 * 1. RenderPass -> renders the cel-shaded oil-impasto 3D forest into HDR + Depth buffer
 * 2. PainterlyPostPass -> Edge-preserving Anisotropic Kuwahara + Depth/Luma Sobel ink lines
 *    + fine cold-press cotton linen weave + color grading & vignette
 *    (On software WebGL, runs lightweight SoftwarePainterlyShader so paper/ink/grade stay consistent)
 * 3. UnrealBloomPass -> glows cleanly over crisp painterly silhouettes (hardware GPUs)
 * 4. SMAAPass -> subpixel morphological anti-aliasing across full-resolution edges
 * 5. OutputPass -> ACES Filmic tone mapping & sRGB output
 */
export class PainterlyPostPipeline {
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass | null;
  private readonly smaaPass: SMAAPass;
  private readonly painterlyPass: ShaderPass;
  private readonly isSoftwareGl: boolean;
  private currentPreset: QualityPreset = 'high';
  public enabled = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    brushes: BrushTextureSet,
    isSoftwareGl: boolean,
    width: number,
    height: number
  ) {
    this.isSoftwareGl = isSoftwareGl;
    const rt1 = createDepthRenderTarget(width, height);
    rt1.texture.name = 'EffectComposer.rt1';
    this.composer = new EffectComposer(renderer, rt1);
    // Give renderTarget2 an independent DepthTexture so RenderPass never shares or drops depth
    const rt2Depth = new THREE.DepthTexture(Math.max(1, width), Math.max(1, height));
    rt2Depth.format = THREE.DepthFormat;
    rt2Depth.type = THREE.UnsignedIntType;
    this.composer.renderTarget2.depthTexture = rt2Depth;

    const renderPass = new RenderPass(scene, camera);
    this.composer.addPass(renderPass);

    this.painterlyPass = new ShaderPass(isSoftwareGl ? SoftwarePainterlyShader : PainterlyPostShader);
    if (!isSoftwareGl && PERF_FLAGS.opt_framegraph_post) {
      this.painterlyPass.material.defines = {
        ...this.painterlyPass.material.defines,
        USE_OPTIMIZED_KUWAHARA: '',
      };
    }
    this.painterlyPass.uniforms.uPaperMap.value = brushes.paperGrainMap;
    this.painterlyPass.uniforms.uImpastoMap.value = brushes.impastoMap;
    this.painterlyPass.uniforms.uResolution.value = new THREE.Vector2(width, height);
    this.painterlyPass.uniforms.uCameraNear.value = camera.near;
    this.painterlyPass.uniforms.uCameraFar.value = camera.far;
    this.painterlyPass.uniforms.uIntensity.value = 0.62;
    this.composer.addPass(this.painterlyPass);

    if (!isSoftwareGl) {
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, width), Math.max(1, height)),
        0.26,
        0.45,
        0.86
      );
      this.composer.addPass(this.bloomPass);
    } else {
      this.bloomPass = null;
    }

    this.smaaPass = new SMAAPass();
    if (PERF_FLAGS.opt_framegraph_post) {
      const internalSmaa = this.smaaPass as unknown as {
        _edgesRT?: THREE.WebGLRenderTarget;
        _weightsRT?: THREE.WebGLRenderTarget;
      };
      if (internalSmaa._edgesRT) {
        internalSmaa._edgesRT.texture.type = THREE.UnsignedByteType;
        internalSmaa._edgesRT.dispose();
      }
      if (internalSmaa._weightsRT) {
        internalSmaa._weightsRT.texture.type = THREE.UnsignedByteType;
        internalSmaa._weightsRT.dispose();
      }
      this.smaaPass.setSize(Math.max(1, width), Math.max(1, height));
    }
    this.composer.addPass(this.smaaPass);

    const outputPass = new OutputPass();
    this.composer.addPass(outputPass);
  }

  public setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    const ew = Math.max(1, Math.floor(width * pixelRatio));
    const eh = Math.max(1, Math.floor(height * pixelRatio));
    this.painterlyPass.uniforms.uResolution.value.set(ew, eh);
  }

  public setQuality(preset: QualityPreset): void {
    this.currentPreset = preset;
    this.smaaPass.enabled = preset !== 'low';
    if (!this.bloomPass) return;

    if (preset === 'low') {
      this.bloomPass.enabled = false;
      this.painterlyPass.enabled = true;
    } else if (preset === 'medium') {
      this.bloomPass.enabled = true;
      this.bloomPass.strength = 0.22;
      this.painterlyPass.enabled = true;
    } else {
      this.bloomPass.enabled = true;
      this.bloomPass.strength = preset === 'ultra' ? 0.32 : 0.26;
      this.painterlyPass.enabled = true;
    }
  }

  public setPainterlyIntensity(intensity: number): void {
    this.painterlyPass.uniforms.uIntensity.value = intensity;
  }

  public getComposer(): EffectComposer {
    return this.composer;
  }

  public getPassNames(): string[] {
    const names = ['RenderPass', 'PainterlyPostPass'];
    if (this.bloomPass) names.push('UnrealBloomPass');
    names.push('SMAAPass', 'OutputPass');
    return names;
  }

  public render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number): void {
    this.painterlyPass.uniforms.uTime.value = time;
    this.painterlyPass.uniforms.uCameraNear.value = camera.near;
    this.painterlyPass.uniforms.uCameraFar.value = camera.far;
    // Always bind the depth buffer corresponding to RenderPass's write target
    this.painterlyPass.uniforms.tDepth.value = this.composer.readBuffer.depthTexture;

    if (!this.enabled || (this.isSoftwareGl && this.currentPreset === 'low')) {
      renderer.render(scene, camera);
    } else {
      this.composer.render();
    }
  }

  public dispose(): void {
    this.composer.renderTarget1.depthTexture?.dispose();
    this.composer.renderTarget2.depthTexture?.dispose();
    this.bloomPass?.dispose();
    this.smaaPass.dispose();
    this.painterlyPass.dispose();
    this.composer.dispose();
  }
}
