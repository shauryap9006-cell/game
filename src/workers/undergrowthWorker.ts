import {
  FlowerSpecies,
  buildFlowerChunkArrays,
  buildGrassChunkArrays,
} from '../world/foliageChunkBuilder';

export type WorkerChunkRequest =
  | {
      kind: 'grass';
      jobId: number;
      tierIdx: number;
      slotIdx: number;
      tx: number;
      tz: number;
      tileSize: number;
      perChunk: number;
      saltOffset: number;
      farBoostXZ: number;
      farBoostY: number;
      siteFloors: Float32Array;
      mowPatches: Float32Array;
    }
  | {
      kind: 'flower';
      jobId: number;
      poolIdx: number;
      isFar: boolean;
      slotIdx: number;
      species: FlowerSpecies;
      minScale: number;
      maxScale: number;
      tx: number;
      tz: number;
      tileSize: number;
      perChunk: number;
      scaleBoost: number;
      saltOffset: number;
    };

export type WorkerChunkResponse =
  | {
      kind: 'grass';
      jobId: number;
      tierIdx: number;
      slotIdx: number;
      tx: number;
      tz: number;
      vis: number;
      minY: number;
      maxY: number;
      matrices: Float32Array;
      colors: Float32Array;
    }
  | {
      kind: 'flower';
      jobId: number;
      poolIdx: number;
      isFar: boolean;
      slotIdx: number;
      tx: number;
      tz: number;
      vis: number;
      minY: number;
      maxY: number;
      matrices: Float32Array;
      petalColors: Float32Array;
      stemColors: Float32Array;
    };

let _matsScratch = new Float32Array(5500 * 16);
let _colAScratch = new Float32Array(5500 * 3);
let _colBScratch = new Float32Array(5500 * 3);

function ensureCapacity(perChunk: number): void {
  if (_matsScratch.length < perChunk * 16) {
    _matsScratch = new Float32Array(perChunk * 16);
    _colAScratch = new Float32Array(perChunk * 3);
    _colBScratch = new Float32Array(perChunk * 3);
  }
}

self.onmessage = (ev: MessageEvent<WorkerChunkRequest>) => {
  const req = ev.data;
  ensureCapacity(req.perChunk);

  if (req.kind === 'grass') {
    const res = buildGrassChunkArrays(req, _matsScratch, _colAScratch);
    const matrices = _matsScratch.slice(0, res.vis * 16);
    const colors = _colAScratch.slice(0, res.vis * 3);
    const msg: WorkerChunkResponse = {
      kind: 'grass',
      jobId: req.jobId,
      tierIdx: req.tierIdx,
      slotIdx: req.slotIdx,
      tx: req.tx,
      tz: req.tz,
      vis: res.vis,
      minY: res.minY,
      maxY: res.maxY,
      matrices,
      colors,
    };
    (self as unknown as Worker).postMessage(msg, [matrices.buffer, colors.buffer]);
  } else {
    const res = buildFlowerChunkArrays(req, _matsScratch, _colAScratch, _colBScratch);
    const matrices = _matsScratch.slice(0, res.vis * 16);
    const petalColors = _colAScratch.slice(0, res.vis * 3);
    const stemColors = _colBScratch.slice(0, res.vis * 3);
    const msg: WorkerChunkResponse = {
      kind: 'flower',
      jobId: req.jobId,
      poolIdx: req.poolIdx,
      isFar: req.isFar,
      slotIdx: req.slotIdx,
      tx: req.tx,
      tz: req.tz,
      vis: res.vis,
      minY: res.minY,
      maxY: res.maxY,
      matrices,
      petalColors,
      stemColors,
    };
    (self as unknown as Worker).postMessage(msg, [matrices.buffer, petalColors.buffer, stemColors.buffer]);
  }
};
