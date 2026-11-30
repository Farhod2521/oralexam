// Asosiy oqim tomonidagi worker mijozi (singleton — sahifalar orasida qayta yuklanmaydi).
import type { FrameResult } from "./types";

type Pending = { resolve: (r: FrameResult | null) => void };

class VisionClient {
  private worker: Worker | null = null;
  private ready: Promise<{ delegate: string; phone: boolean }> | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private busy = false;
  phoneEnabled = false;

  init(enablePhone = true): Promise<{ delegate: string; phone: boolean }> {
    if (this.ready) return this.ready;
    this.worker = new Worker(new URL("./proctor.worker.ts", import.meta.url));
    this.ready = new Promise((resolve, reject) => {
      const w = this.worker!;
      w.onmessage = (e: MessageEvent) => {
        const m = e.data;
        if (m.type === "ready") {
          this.phoneEnabled = m.phone;
          resolve({ delegate: m.delegate, phone: m.phone });
        } else if (m.type === "error") {
          reject(new Error(m.message));
        } else if (m.type === "result") {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          this.busy = false;
          p?.resolve(m.error ? null : (m.result as FrameResult));
        }
      };
      w.onerror = (e) => reject(new Error(e.message));
      w.postMessage({ type: "init", origin: location.origin, enablePhone });
    });
    this.ready.catch(() => {
      this.ready = null;
      this.worker?.terminate();
      this.worker = null;
    });
    return this.ready;
  }

  /** Kadrni tahlil qiladi. Worker band bo'lsa null qaytaradi (kadr tashlab ketiladi). */
  async analyze(video: HTMLVideoElement, opts: { runPhone?: boolean; wantLandmarks?: boolean } = {}): Promise<FrameResult | null> {
    if (!this.worker || this.busy) return null;
    if (video.readyState < 2 || !video.videoWidth) return null;
    this.busy = true;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(video);
    } catch {
      this.busy = false;
      return null;
    }
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.pending.set(id, { resolve });
      this.worker!.postMessage(
        { type: "frame", id, bitmap, ts: performance.now(), runPhone: !!opts.runPhone && this.phoneEnabled, wantLandmarks: !!opts.wantLandmarks },
        [bitmap],
      );
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          this.busy = false;
          resolve(null);
        }
      }, 3000);
    });
  }
}

let client: VisionClient | null = null;
export function vision(): VisionClient {
  if (!client) client = new VisionClient();
  return client;
}
