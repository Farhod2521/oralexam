// Qoidalar mexanizmi: kadr natijalaridan hodisalarni (boshlanish/tugash) hosil qiladi.
import type {
  Calibration,
  EventType,
  FrameResult,
  GazeDir,
  GazeState,
  Level,
  ProctorEvent,
  Severity,
  Thresholds,
} from "./types";

export const DEFAULT_SEVERITY: Record<EventType, Severity> = {
  look_side: "warning",
  look_down: "warning",
  look_up: "warning",
  frequent_glance: "warning",
  reading_pattern: "info",
  no_face: "warning",
  multiple_faces: "critical",
  phone_detected: "critical",
  face_out_of_frame: "warning",
  tab_hidden: "critical",
  window_blur: "warning",
  fullscreen_exit: "warning",
  camera_off: "critical",
  mic_off: "critical",
};

export interface RuleCallbacks {
  start(ev: ProctorEvent): void;
  end(ev: ProctorEvent): void;
  instant(ev: ProctorEvent): void;
  changed(): void; // banner/level o'zgardi
}

interface Cond {
  since: number | null;
  falseSince: number | null;
  event: ProctorEvent | null;
}

function uid(): string {
  return (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/-/g, "").slice(0, 32);
}

export class RuleEngine {
  private conds = new Map<string, Cond>();
  private lastAlertEnd = new Map<EventType, number>();
  private glances: { dir: string; at: number }[] = [];
  private phonePos = 0;
  private phoneNeg = 0;
  private phoneActive = false;
  private smooth: { yaw: number; pitch: number; irisH: number; irisV: number } | null = null;
  private irisTrail: { t: number; h: number }[] = [];
  private sweeps: number[] = [];
  private lastReadingAt = 0;
  gaze: GazeState = { dir: "none", yawDev: 0, pitchDev: 0, irisH: 0.5, irisV: 0.5, faceCount: 0 };

  constructor(
    private th: Thresholds,
    private cal: Calibration,
    private now: () => number,
    private cb: RuleCallbacks,
  ) {}

  setThresholds(th: Thresholds) {
    this.th = th;
  }

  // ---------- gaze ----------
  classify(f: FrameResult): GazeState {
    if (!f.face || f.faceCount === 0) {
      this.smooth = null;
      return { dir: "none", yawDev: 0, pitchDev: 0, irisH: 0.5, irisV: 0.5, faceCount: f.faceCount };
    }
    const a = 0.5;
    const raw = f.face;
    const s = this.smooth
      ? {
          yaw: this.smooth.yaw + a * (raw.yaw - this.smooth.yaw),
          pitch: this.smooth.pitch + a * (raw.pitch - this.smooth.pitch),
          irisH: this.smooth.irisH + a * (raw.irisH - this.smooth.irisH),
          irisV: raw.blink > 0.45 ? this.smooth.irisV : this.smooth.irisV + a * (raw.irisV - this.smooth.irisV),
        }
      : { yaw: raw.yaw, pitch: raw.pitch, irisH: raw.irisH, irisV: raw.irisV };
    this.smooth = s;

    const c = this.cal;
    const th = this.th;
    const yawDev = (s.yaw - c.yaw0) * c.headLeftSign; // + = o'quvchining chapi
    const pitchDev = (s.pitch - c.pitch0) * c.headDownSign; // + = past
    const blinking = raw.blink > 0.5;

    const hSpan = Math.max(c.iris.hMax - c.iris.hMin, 0.01);
    const vSpan = Math.max(c.iris.vMax - c.iris.vMin, 0.01);
    const mH = Math.max(th.iris_margin_min, hSpan * th.iris_margin_frac);
    const mV = Math.max(th.iris_margin_min, vSpan * th.iris_margin_frac);

    let eyeSide: GazeDir | null = null;
    if (s.irisH > c.iris.hMax + mH) eyeSide = c.leftIsHigherIrisH ? "left" : "right";
    else if (s.irisH < c.iris.hMin - mH) eyeSide = c.leftIsHigherIrisH ? "right" : "left";

    const eyeDown = !blinking && (s.irisV > c.iris.vMax + mV || raw.lookDown > c.blend.down0 + th.blend_down_delta);
    const eyeUp = !blinking && (s.irisV < c.iris.vMin - mV || raw.lookUp > c.blend.up0 + th.blend_up_delta);

    const headSide: GazeDir | null = Math.abs(yawDev) > th.yaw_limit_deg ? (yawDev > 0 ? "left" : "right") : null;
    const down = pitchDev > th.pitch_down_limit_deg || eyeDown;
    const up = -pitchDev > th.pitch_up_limit_deg || eyeUp;

    let dir: GazeDir = "center";
    if (down) dir = "down";
    else if (headSide || eyeSide) dir = (headSide || eyeSide)!;
    else if (up) dir = "up";
    return { dir, yawDev, pitchDev, irisH: s.irisH, irisV: s.irisV, faceCount: f.faceCount };
  }

  // ---------- umumiy holat mashinasi ----------
  private track(
    key: string,
    type: EventType,
    active: boolean,
    thresholdMs: number,
    now: number,
    extra: { direction?: string; metadata?: Record<string, unknown>; glance?: string } = {},
  ) {
    let c = this.conds.get(key);
    if (!c) {
      c = { since: null, falseSince: null, event: null };
      this.conds.set(key, c);
    }
    if (active) {
      c.falseSince = null;
      if (c.since === null) c.since = now;
      if (!c.event && now - c.since >= thresholdMs) {
        const last = this.lastAlertEnd.get(type) ?? 0;
        c.event = {
          id: uid(),
          type,
          severity: DEFAULT_SEVERITY[type],
          direction: extra.direction,
          startedAt: c.since,
          metadata: extra.metadata,
          alert: now - last >= this.th.cooldown_s * 1000,
        };
        this.cb.start(c.event);
        this.cb.changed();
      } else if (c.event && extra.metadata) {
        c.event.metadata = { ...c.event.metadata, ...extra.metadata };
      }
      return;
    }
    // faol emas
    if (c.since !== null && !c.event) {
      const dur = now - c.since;
      if (extra.glance && dur >= this.th.glance_min_ms) this.addGlance(extra.glance, now);
      c.since = null;
      return;
    }
    if (c.event) {
      if (c.falseSince === null) c.falseSince = now;
      if (now - c.falseSince >= this.th.banner_hide_ms) {
        const ev = c.event;
        ev.endedAt = c.falseSince;
        const dur = ev.endedAt - ev.startedAt;
        if (ev.type === "no_face" && dur > Math.max(10000, this.th.no_face_ms * 4)) ev.severity = "critical";
        if (ev.alert) this.lastAlertEnd.set(ev.type, now);
        c.event = null;
        c.since = null;
        c.falseSince = null;
        this.cb.end(ev);
        this.cb.changed();
      }
    }
  }

  private addGlance(dir: string, now: number) {
    const win = this.th.frequent_glance_window_s * 1000;
    this.glances = this.glances.filter((g) => now - g.at <= win);
    this.glances.push({ dir, at: now });
    const same = this.glances.filter((g) => g.dir === dir);
    if (same.length >= this.th.frequent_glance_count) {
      this.glances = this.glances.filter((g) => g.dir !== dir);
      const last = this.lastAlertEnd.get("frequent_glance") ?? 0;
      const alert = now - last >= this.th.cooldown_s * 1000;
      if (alert) this.lastAlertEnd.set("frequent_glance", now);
      this.cb.instant({
        id: uid(),
        type: "frequent_glance",
        severity: "warning",
        direction: dir,
        startedAt: same[0].at,
        endedAt: now,
        metadata: { count: same.length, window_s: this.th.frequent_glance_window_s },
        alert,
      });
      if (alert) this.flashAlert("frequent_glance", now);
    }
  }

  // Bir martalik hodisa uchun bannerni qisqa muddat ko'rsatish
  private flashes: { type: EventType; until: number }[] = [];
  private flashAlert(type: EventType, now: number) {
    this.flashes.push({ type, until: now + 3000 });
    this.cb.changed();
  }

  private readingPattern(g: GazeState, now: number) {
    if (!this.th.reading_pattern_enabled) return;
    const off = g.dir === "left" || g.dir === "right" || g.dir === "down";
    if (!off) {
      this.irisTrail = [];
      return;
    }
    this.irisTrail.push({ t: now, h: g.irisH });
    this.irisTrail = this.irisTrail.filter((p) => now - p.t <= 1500);
    const n = this.irisTrail.length;
    if (n >= 5) {
      const last = this.irisTrail[n - 1].h - this.irisTrail[n - 2].h;
      // oldingi siljish (sekin, bir yo'nalishda)
      let drift = 0;
      let mono = true;
      for (let i = 1; i < n - 1; i++) {
        const d = this.irisTrail[i].h - this.irisTrail[i - 1].h;
        drift += d;
        if (i > 1 && Math.sign(d) !== Math.sign(drift) && Math.abs(d) > 0.004) mono = false;
      }
      // keskin qaytish ("keyingi qatorga o'tish")
      if (mono && Math.abs(drift) >= 0.04 && Math.sign(last) === -Math.sign(drift) && Math.abs(last) >= 0.05) {
        this.sweeps.push(now);
        this.irisTrail = [this.irisTrail[n - 1]];
      }
    }
    this.sweeps = this.sweeps.filter((t) => now - t <= 6000);
    if (this.sweeps.length >= 3 && now - this.lastReadingAt > 20000) {
      this.lastReadingAt = now;
      this.sweeps = [];
      const alert = this.th.reading_pattern_alert;
      this.cb.instant({
        id: uid(),
        type: "reading_pattern",
        severity: "info",
        direction: g.dir,
        startedAt: now - 6000,
        endedAt: now,
        metadata: { sweeps: 3, experimental: true },
        alert,
      });
      if (alert) this.flashAlert("reading_pattern", now);
    }
  }

  // ---------- kadr yangilanishi ----------
  update(f: FrameResult) {
    const now = this.now();
    const th = this.th;
    const g = this.classify(f);
    this.gaze = g;
    const hasFace = f.faceCount > 0 && !!f.face;
    const meta = f.face
      ? {
          yaw: +g.yawDev.toFixed(1),
          pitch: +g.pitchDev.toFixed(1),
          irisH: +g.irisH.toFixed(3),
          irisV: +g.irisV.toFixed(3),
        }
      : undefined;

    this.track("no_face", "no_face", f.faceCount === 0, th.no_face_ms, now);
    this.track("multiple_faces", "multiple_faces", f.faceCount >= 2, 400, now, { metadata: { faces: f.faceCount } });

    let out = false;
    if (hasFace && f.face) {
      const b = f.face.bbox;
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const m = th.face_center_margin;
      out = b.w < th.min_face_width || cx < m || cx > 1 - m || cy < m || cy > 1 - m;
    }
    this.track("face_out", "face_out_of_frame", out, th.face_out_ms, now, {
      metadata: f.face ? { width: +f.face.bbox.w.toFixed(3) } : undefined,
    });

    const gazeOk = hasFace && f.faceCount === 1;
    this.track("side:left", "look_side", gazeOk && g.dir === "left", th.look_side_ms, now, { direction: "left", metadata: meta, glance: "left" });
    this.track("side:right", "look_side", gazeOk && g.dir === "right", th.look_side_ms, now, { direction: "right", metadata: meta, glance: "right" });
    this.track("down", "look_down", gazeOk && g.dir === "down", th.look_down_ms, now, { direction: "down", metadata: meta, glance: "down" });
    this.track("up", "look_up", gazeOk && g.dir === "up", th.look_up_ms, now, { direction: "up", metadata: meta, glance: "up" });

    if (f.phone !== undefined) {
      if (f.phone && f.phone.score >= th.phone_confidence) {
        this.phonePos++;
        this.phoneNeg = 0;
      } else {
        this.phoneNeg++;
        this.phonePos = 0;
      }
      if (this.phonePos >= th.phone_consecutive) this.phoneActive = true;
      if (this.phoneNeg >= 2) this.phoneActive = false;
    }
    this.track("phone", "phone_detected", this.phoneActive, 0, now, {
      metadata: f.phone ? { confidence: +f.phone.score.toFixed(2) } : undefined,
    });

    if (gazeOk) this.readingPattern(g, now);

    // cooldown tugagach — hali davom etayotgan hodisa uchun banner yoqiladi
    for (const c of this.conds.values()) {
      if (c.event && !c.event.alert) {
        const last = this.lastAlertEnd.get(c.event.type) ?? 0;
        if (now - last >= th.cooldown_s * 1000) {
          c.event.alert = true;
          this.cb.changed();
        }
      }
    }
    const before = this.flashes.length;
    this.flashes = this.flashes.filter((x) => x.until > now);
    if (before !== this.flashes.length) this.cb.changed();
  }

  /** Brauzer hodisalari: tab, fokus, fullscreen, kamera/mikrofon. */
  external(type: EventType, active: boolean, metadata?: Record<string, unknown>) {
    const now = this.now();
    const key = `ext:${type}`;
    let c = this.conds.get(key);
    if (!c) {
      c = { since: null, falseSince: null, event: null };
      this.conds.set(key, c);
    }
    if (active && !c.event) {
      const last = this.lastAlertEnd.get(type) ?? 0;
      c.event = {
        id: uid(),
        type,
        severity: DEFAULT_SEVERITY[type],
        startedAt: now,
        metadata,
        alert: now - last >= this.th.cooldown_s * 1000 || type === "camera_off" || type === "mic_off",
      };
      this.cb.start(c.event);
      this.cb.changed();
    } else if (!active && c.event) {
      const ev = c.event;
      ev.endedAt = now;
      if (ev.alert) this.lastAlertEnd.set(type, now);
      c.event = null;
      this.cb.end(ev);
      this.cb.changed();
    }
  }

  openEvents(): ProctorEvent[] {
    return [...this.conds.values()].map((c) => c.event).filter((e): e is ProctorEvent => !!e);
  }

  /** O'quvchiga ko'rsatiladigan banner turlari (ustuvorlik bo'yicha). */
  activeAlerts(): EventType[] {
    const types = this.openEvents().filter((e) => e.alert).map((e) => e.type);
    for (const f of this.flashes) types.push(f.type);
    const order: EventType[] = [
      "camera_off", "mic_off", "phone_detected", "multiple_faces", "no_face", "tab_hidden", "window_blur",
      "fullscreen_exit", "face_out_of_frame", "look_down", "look_side", "look_up", "frequent_glance", "reading_pattern",
    ];
    return order.filter((t) => types.includes(t));
  }

  level(): Level {
    const open = this.openEvents();
    if (open.some((e) => e.severity === "critical")) return "critical";
    if (open.some((e) => e.severity === "warning")) return "warn";
    if (this.flashes.length) return "warn";
    return "ok";
  }

  /** Seans tugaganda ochiq hodisalarni yopadi. */
  closeAll() {
    const now = this.now();
    for (const c of this.conds.values()) {
      if (c.event) {
        const ev = c.event;
        ev.endedAt = now;
        c.event = null;
        this.cb.end(ev);
      }
      c.since = null;
      c.falseSince = null;
    }
    this.cb.changed();
  }
}
