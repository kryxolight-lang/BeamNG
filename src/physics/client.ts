/**
 * Main thread bridge to the physics worker.
 *
 * The worker boots the WASM kernel and then answers with a `ready` message.
 * Every command issued before that moment is queued and flushed once the
 * kernel is live, so the main thread never has to care about the boot order.
 */
import type {
  ControlInput,
  MainToWorker,
  TuneSettings,
  VehicleDef,
  WorkerFrame,
  WorkerToMain,
  WorkerWorld,
} from './types';

export class PhysicsClient {
  private worker: Worker;
  private ready = false;
  private queue: MainToWorker[] = [];
  onFrame: ((frame: WorkerFrame) => void) | null = null;
  onReady: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerToMain>) => {
      const data = ev.data;
      if (data.type === 'ready') {
        this.markReady();
        return;
      }
      if (data.type === 'frame') {
        this.onFrame?.(data);
      }
    };
    this.worker.onerror = (ev) => {
      const message = ev.message || 'physics worker crashed';
      console.error('[physics] worker error', message);
      this.onError?.(message);
    };
  }

  init(wasmUrl: string) {
    this.worker.postMessage({ type: 'init', wasmUrl } satisfies MainToWorker);
  }

  private post(msg: MainToWorker) {
    if (!this.ready && msg.type !== 'init') {
      this.queue.push(msg);
      return;
    }
    this.worker.postMessage(msg);
  }

  markReady() {
    if (this.ready) return;
    this.ready = true;
    for (const m of this.queue) this.worker.postMessage(m);
    this.queue.length = 0;
    this.onReady?.();
  }

  get isReady() {
    return this.ready;
  }

  addVehicle(
    def: VehicleDef,
    id: string,
    player: boolean,
    position: [number, number, number],
    heading: number,
    aiRoad?: number,
  ) {
    this.post({ type: 'addVehicle', def, id, player, position, heading, aiRoad });
  }

  removeVehicle(id: string) {
    this.post({ type: 'removeVehicle', id });
  }

  setControl(control: ControlInput) {
    this.post({ type: 'control', control });
  }

  setWorld(world: WorkerWorld) {
    this.post({ type: 'setWorld', world });
  }

  resetVehicle(id: string) {
    this.post({ type: 'resetVehicle', id });
  }

  repairVehicle(id: string) {
    this.post({ type: 'repairVehicle', id });
  }

  action(id: string, action: string) {
    this.post({ type: 'action', id, action });
  }

  tune(id: string, tune: Partial<TuneSettings>) {
    this.post({ type: 'tune', id, tune });
  }

  setPaused(paused: boolean) {
    this.post({ type: 'setPaused', paused });
  }

  setQuality(level: number) {
    this.post({ type: 'setQuality', level });
  }

  teleport(id: string, position: [number, number, number], heading: number) {
    this.post({ type: 'teleport', id, position, heading });
  }

  dispose() {
    this.worker.terminate();
  }
}
