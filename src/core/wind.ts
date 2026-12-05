import * as THREE from 'three';

/**
 * Global coherent wind field driving grass, tree foliage, branch sway,
 * Lyra's Verlet cape, falling leaves, clouds, and ambient wind soundscape.
 */
export class WindSystem {
  public readonly direction = new THREE.Vector2(0.84, 0.54).normalize();
  public baseStrength = 1.0;
  public currentStrength = 1.0;
  public gustIntensity = 0.0;
  private time = 0;

  public update(dt: number, strengthMultiplier: number): void {
    this.time += dt;
    this.baseStrength = strengthMultiplier;

    // Gently meandering wind azimuth over ~40 seconds
    const angle = 0.56 + Math.sin(this.time * 0.14) * 0.48 + Math.cos(this.time * 0.06) * 0.25;
    this.direction.set(Math.cos(angle), Math.sin(angle));

    // Rolling forest gusts
    const gustWave =
      Math.sin(this.time * 0.65) * 0.5 +
      Math.sin(this.time * 1.45 + 1.7) * 0.3 +
      Math.cos(this.time * 0.27 - 0.8) * 0.2;
    this.gustIntensity = Math.max(0, gustWave * 0.5 + 0.5);
    this.currentStrength = this.baseStrength * (0.68 + this.gustIntensity * 0.72);
  }

  /**
   * Samples a 3D turbulent wind velocity vector at world position (x, y, z)
   * without allocating any objects.
   */
  public sampleAt(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const wave =
      Math.sin(x * 0.11 + z * 0.09 - this.time * 2.1) * 0.55 +
      Math.cos(x * 0.23 - z * 0.17 - this.time * 3.3) * 0.45;
    const heightBoost = 0.75 + Math.min(1.4, Math.max(0, y * 0.08));
    const speed = this.currentStrength * (2.6 + wave * 1.35) * heightBoost;

    out.set(
      this.direction.x * speed + Math.cos(this.time * 2.7 + z * 0.4) * 0.45 * this.currentStrength,
      Math.sin(this.time * 1.9 + x * 0.35 + z * 0.25) * 0.55 * this.currentStrength,
      this.direction.y * speed + Math.sin(this.time * 2.4 + x * 0.38) * 0.45 * this.currentStrength
    );
    return out;
  }
}
