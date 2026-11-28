/** Web Worker: synthesises instrument buffers off the main thread (see synth.ts). */
import { runSynthTask } from "./synth";

interface Req {
  id: number;
  task: string;
  sr: number;
  lowPower: boolean;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Req>) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
};

scope.onmessage = (e) => {
  const { id, task, sr, lowPower } = e.data;
  const t0 = performance.now();
  try {
    const parts = runSynthTask(task, sr, lowPower);
    const transfer: Transferable[] = [];
    for (const p of parts) for (const c of p.raw.channels) transfer.push(c.buffer as ArrayBuffer);
    scope.postMessage({ id, task, parts, ms: performance.now() - t0 }, transfer);
  } catch (err) {
    scope.postMessage({ id, task, error: String(err) });
  }
};
