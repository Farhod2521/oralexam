// Hodisalarni backendga (REST + screenshot) va o'qituvchiga (data channel) yuborish.
import type { Room } from "livekit-client";
import { api } from "@/lib/api";
import { publish, TOPIC_PROCTOR } from "@/lib/live";
import { captureBlob, captureThumb } from "./capture";
import type { ProctorEvent } from "./types";

interface Pending {
  ev: ProctorEvent;
  created: boolean; // backendda bormi
}

export class EventReporter {
  private queue = new Map<string, Pending>();
  private known = new Set<string>();
  private shots = new Map<string, Blob>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;
  onScore?: (v: number) => void;

  constructor(
    private sessionId: string,
    private room: () => Room | undefined,
    private video: () => HTMLVideoElement | null,
  ) {}

  start() {
    if (!this.timer) this.timer = setInterval(() => this.flush(), 1500);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async snap(ev: ProctorEvent): Promise<string | undefined> {
    const v = this.video();
    if (!v) return undefined;
    const thumb = captureThumb(v);
    const blob = await captureBlob(v);
    if (blob) this.shots.set(ev.id, blob);
    return thumb;
  }

  async onStart(ev: ProctorEvent) {
    const thumb = await this.snap(ev);
    publish(this.room(), TOPIC_PROCTOR, { kind: "event_start", ev, thumb });
    this.enqueue(ev);
  }

  onEnd(ev: ProctorEvent) {
    publish(this.room(), TOPIC_PROCTOR, { kind: "event_end", ev });
    this.enqueue(ev);
  }

  async onInstant(ev: ProctorEvent) {
    const thumb = await this.snap(ev);
    publish(this.room(), TOPIC_PROCTOR, { kind: "event_instant", ev, thumb });
    this.enqueue(ev);
  }

  private enqueue(ev: ProctorEvent) {
    this.queue.set(ev.id, { ev: { ...ev }, created: this.known.has(ev.id) });
  }

  async flush() {
    if (this.flushing || !this.queue.size) return;
    this.flushing = true;
    const batch = [...this.queue.values()].slice(0, 50);
    try {
      const res = await api<{ suspicion_score: number }>(`/sessions/${this.sessionId}/events`, {
        body: {
          events: batch.map(({ ev }) => ({
            client_event_id: ev.id,
            type: ev.type,
            severity: ev.severity,
            direction: ev.direction ?? null,
            started_at: new Date(ev.startedAt).toISOString(),
            ended_at: ev.endedAt ? new Date(ev.endedAt).toISOString() : null,
            duration_ms: ev.endedAt ? Math.max(0, Math.round(ev.endedAt - ev.startedAt)) : null,
            metadata: ev.metadata ?? null,
          })),
        },
        noRedirect: true,
      });
      for (const p of batch) {
        // yuborilgandan keyin yangilangan bo'lsa — navbatda qoladi
        if (this.queue.get(p.ev.id)?.ev.endedAt === p.ev.endedAt) this.queue.delete(p.ev.id);
        this.known.add(p.ev.id);
      }
      this.onScore?.(res.suspicion_score);
      publish(this.room(), TOPIC_PROCTOR, { kind: "score", value: res.suspicion_score });
      await this.uploadShots();
    } catch (e) {
      console.warn("Hodisalar yuborilmadi, keyinroq qayta urinadi", e);
    } finally {
      this.flushing = false;
    }
  }

  private async uploadShots() {
    for (const [id, blob] of [...this.shots.entries()]) {
      if (!this.known.has(id)) continue;
      const form = new FormData();
      form.append("file", blob, `${id}.jpg`);
      try {
        await api(`/sessions/${this.sessionId}/events/${id}/screenshot`, { method: "PUT", form, noRedirect: true });
        this.shots.delete(id);
      } catch {
        /* keyingi flush'da */
      }
    }
  }
}
