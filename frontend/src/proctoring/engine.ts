// ProctorEngine: video -> worker -> qoidalar -> hodisalar. UI uchun holatni tarqatadi.
import { RuleEngine, type RuleCallbacks } from "./rules";
import type { Calibration, EventType, FrameResult, GazeState, Level, ProctorEvent, Thresholds } from "./types";
import { vision } from "./vision";

export interface EngineSnapshot {
  level: Level;
  alerts: EventType[];
  gaze: GazeState;
  frame: FrameResult | null;
  open: ProctorEvent[];
}

export interface EngineHandlers {
  onStart?(ev: ProctorEvent): void;
  onEnd?(ev: ProctorEvent): void;
  onInstant?(ev: ProctorEvent): void;
}

export class ProctorEngine {
  rules: RuleEngine;
  private timer: ReturnType<typeof setInterval> | null = null;
  private frameNo = 0;
  private listeners = new Set<(s: EngineSnapshot) => void>();
  private lastFrame: FrameResult | null = null;
  debug = false;

  constructor(
    private video: HTMLVideoElement,
    private th: Thresholds,
    cal: Calibration,
    now: () => number,
    private handlers: EngineHandlers = {},
  ) {
    const cb: RuleCallbacks = {
      start: (ev) => this.handlers.onStart?.(ev),
      end: (ev) => this.handlers.onEnd?.(ev),
      instant: (ev) => this.handlers.onInstant?.(ev),
      changed: () => this.emit(),
    };
    this.rules = new RuleEngine(th, cal, now, cb);
  }

  async init() {
    await vision().init(true);
  }

  start() {
    if (this.timer) return;
    const fps = Math.min(Math.max(this.th.analysis_fps, 2), 15);
    const phoneEvery = Math.max(1, Math.round(fps / Math.max(this.th.phone_fps, 0.5)));
    this.timer = setInterval(async () => {
      this.frameNo++;
      const res = await vision().analyze(this.video, {
        runPhone: this.frameNo % phoneEvery === 0,
        wantLandmarks: this.debug,
      });
      if (!res) return;
      this.lastFrame = res;
      this.rules.update(res);
      this.emit();
    }, 1000 / fps);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Brauzer/track hodisalari (tab, fokus, fullscreen, kamera, mikrofon). */
  external(type: EventType, active: boolean, meta?: Record<string, unknown>) {
    this.rules.external(type, active, meta);
  }

  snapshot(): EngineSnapshot {
    return {
      level: this.rules.level(),
      alerts: this.rules.activeAlerts(),
      gaze: this.rules.gaze,
      frame: this.lastFrame,
      open: this.rules.openEvents(),
    };
  }

  subscribe(fn: (s: EngineSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
  }

  closeAll() {
    this.rules.closeAll();
  }
}
