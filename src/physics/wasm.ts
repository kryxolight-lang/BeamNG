/**
 * Loader + thin typed wrapper around the hand written WebAssembly kernel.
 *
 * The same module is used by the physics worker (spring forces, integration)
 * and by the renderer (mesh skinning + normal generation).
 */

export interface WasmExports {
  memory: WebAssembly.Memory;
  transformNodes(
    n: number,
    rest: number,
    plastic: number,
    deform: number,
    out: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
    tx: number,
    ty: number,
    tz: number,
  ): void;
  beamForces(nb: number, beams: number, out: number): void;
  accumulateForces(
    nb: number,
    i1: number,
    i2: number,
    bf: number,
    nf: number,
    nc: number,
  ): void;
  integrateDeform(
    n: number,
    deform: number,
    vel: number,
    force: number,
    invMass: number,
    dt: number,
    damp: number,
  ): void;
  skinMesh(
    vcount: number,
    src: number,
    idxAttr: number,
    wAttr: number,
    dst: number,
    nodePos: number,
    nodeRest: number,
    n: number,
  ): void;
  computeNormals(
    pos: number,
    idx: number,
    icount: number,
    nrm: number,
    vcount: number,
  ): void;
  copyBlock(dst: number, src: number, bytes: number): void;
  peek(p: number): number;
  poke(p: number, v: number): void;
}

export class WasmKernel {
  readonly ex: WasmExports;
  /** byte offset of the next free region */
  private cursor = 0;

  private constructor(ex: WasmExports) {
    this.ex = ex;
  }

  static async load(url: string): Promise<WasmKernel> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch WASM kernel: ${res.status}`);
    const bytes = await res.arrayBuffer();
    return WasmKernel.fromBytes(bytes);
  }

  /** Instantiates the kernel from raw bytes (used by the test harness). */
  static async fromBytes(bytes: ArrayBuffer): Promise<WasmKernel> {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const k = new WasmKernel(instance.exports as unknown as WasmExports);
    // leave the first 4 KiB for scratch use
    k.cursor = 4096;
    return k;
  }

  /** Number of bytes handed out so far. */
  get used(): number {
    return this.cursor;
  }

  /**
   * Allocate `bytes` of linear memory, returns the byte offset.
   *
   * Growing the memory detaches every typed array view that was taken on the
   * old buffer, so views have to be fetched again after an allocation.
   */
  alloc(bytes: number): number {
    const need = this.cursor + bytes + 16;
    const have = this.ex.memory.buffer.byteLength;
    if (need > have) {
      this.ex.memory.grow(Math.ceil((need - have) / 65536) + 8);
    }
    const ptr = this.cursor;
    this.cursor += Math.ceil(bytes / 16) * 16;
    return ptr;
  }

  get f32(): Float32Array {
    return new Float32Array(this.ex.memory.buffer);
  }
  get i32(): Int32Array {
    return new Int32Array(this.ex.memory.buffer);
  }
  get u8(): Uint8Array {
    return new Uint8Array(this.ex.memory.buffer);
  }
}
