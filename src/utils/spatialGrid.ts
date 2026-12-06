/**
 * Allocation-free 2D uniform grid spatial hash for static cylindrical obstacles & trees.
 * Each item is inserted once at its center cell; queries expand bounds by `radius + maxItemRadius`
 * so zero deduplication Sets or array allocations occur per query.
 */
export interface SpatialPoint2D {
  x: number;
  z: number;
  radius?: number;
}

export class SpatialHash2D<T extends SpatialPoint2D> {
  private readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly buckets = new Map<number, T[]>();
  private readonly pool: T[][] = [];
  private poolUsed = 0;
  private maxItemRadius = 0;

  constructor(cellSize = 32) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  private static cellKey(cx: number, cz: number): number {
    return ((cx + 2048) << 12) | ((cz + 2048) & 0xfff);
  }

  public clear(): void {
    for (let i = 0; i < this.poolUsed; i++) {
      this.pool[i].length = 0;
    }
    this.buckets.clear();
    this.poolUsed = 0;
    this.maxItemRadius = 0;
  }

  public insert(item: T): void {
    const cx = Math.floor(item.x * this.invCellSize);
    const cz = Math.floor(item.z * this.invCellSize);
    const key = SpatialHash2D.cellKey(cx, cz);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.poolUsed < this.pool.length) {
        bucket = this.pool[this.poolUsed++];
      } else {
        bucket = [];
        this.pool.push(bucket);
        this.poolUsed++;
      }
      this.buckets.set(key, bucket);
    }
    bucket.push(item);
    const r = item.radius ?? 0;
    if (r > this.maxItemRadius) this.maxItemRadius = r;
  }

  public rebuild(items: readonly T[]): void {
    this.clear();
    for (let i = 0; i < items.length; i++) {
      this.insert(items[i]);
    }
  }

  public queryRadius(x: number, z: number, radius: number, out: T[]): T[] {
    out.length = 0;
    const pad = radius + this.maxItemRadius;
    const minCx = Math.floor((x - pad) * this.invCellSize);
    const maxCx = Math.floor((x + pad) * this.invCellSize);
    const minCz = Math.floor((z - pad) * this.invCellSize);
    const maxCz = Math.floor((z + pad) * this.invCellSize);

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.buckets.get(SpatialHash2D.cellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          out.push(bucket[i]);
        }
      }
    }
    return out;
  }
}
