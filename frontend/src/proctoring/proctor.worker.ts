/// <reference lib="webworker" />
// Web Worker: MediaPipe Face Landmarker + COCO-SSD. Asosiy oqimni bo'shatadi.
// Klassik worker sifatida yig'iladi (MediaPipe wasm yuklovchisi importScripts ishlatadi).
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import * as tf from "@tensorflow/tfjs";
import * as cocoSsd from "@tensorflow-models/coco-ssd";
import { DEBUG_POINTS, bboxOf, faceDataFrom } from "./gaze";
import type { FrameResult } from "./types";

declare const self: DedicatedWorkerGlobalScope;

const MP_VERSION = "0.10.21";
const CDN = {
  wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`,
  face: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  coco: "https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/model.json",
};

let landmarker: FaceLandmarker | null = null;
let coco: cocoSsd.ObjectDetection | null = null;
let lastTs = 0;
const small = new OffscreenCanvas(64, 48);
const smallCtx = small.getContext("2d", { willReadFrequently: true })!;
const mid = new OffscreenCanvas(320, 240);
const midCtx = mid.getContext("2d", { willReadFrequently: true })!;

async function exists(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: "HEAD" });
    return r.ok;
  } catch {
    return false;
  }
}

async function initFace(origin: string) {
  const localWasm = `${origin}/models/mediapipe-wasm`;
  const localModel = `${origin}/models/face_landmarker.task`;
  const useLocal = (await exists(`${localWasm}/vision_wasm_internal.js`)) && (await exists(localModel));
  const fileset = await FilesetResolver.forVisionTasks(useLocal ? localWasm : CDN.wasm);
  const opts = (delegate: "GPU" | "CPU") => ({
    baseOptions: { modelAssetPath: useLocal ? localModel : CDN.face, delegate },
    runningMode: "VIDEO" as const,
    numFaces: 3,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
  try {
    landmarker = await FaceLandmarker.createFromOptions(fileset, opts("GPU"));
    return "GPU";
  } catch {
    landmarker = await FaceLandmarker.createFromOptions(fileset, opts("CPU"));
    return "CPU";
  }
}

async function initPhone(origin: string) {
  try {
    await tf.setBackend("webgl");
  } catch {
    await tf.setBackend("cpu");
  }
  await tf.ready();
  const local = `${origin}/models/coco-ssd/model.json`;
  coco = await cocoSsd.load({
    base: "lite_mobilenet_v2",
    modelUrl: (await exists(local)) ? local : CDN.coco,
  });
}

function brightnessOf(bitmap: ImageBitmap): number {
  smallCtx.drawImage(bitmap, 0, 0, 64, 48);
  const d = smallCtx.getImageData(0, 0, 64, 48).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return sum / (d.length / 4);
}

async function detectPhone(bitmap: ImageBitmap) {
  if (!coco) return undefined;
  midCtx.drawImage(bitmap, 0, 0, 320, 240);
  const img = midCtx.getImageData(0, 0, 320, 240);
  const preds = await coco.detect(img as unknown as ImageData, 10, 0.3);
  const phones = preds.filter((p) => p.class === "cell phone").sort((a, b) => b.score - a.score);
  if (!phones.length) return null;
  const [x, y, w, h] = phones[0].bbox;
  return { score: phones[0].score, bbox: { x: x / 320, y: y / 240, w: w / 320, h: h / 240 } };
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  if (msg.type === "init") {
    try {
      const delegate = await initFace(msg.origin);
      let phone = false;
      if (msg.enablePhone) {
        try {
          await initPhone(msg.origin);
          phone = true;
        } catch (err) {
          console.warn("COCO-SSD yuklanmadi", err);
        }
      }
      self.postMessage({ type: "ready", delegate, phone });
    } catch (err) {
      self.postMessage({ type: "error", message: String(err) });
    }
    return;
  }
  if (msg.type === "frame") {
    const bitmap: ImageBitmap = msg.bitmap;
    const t0 = performance.now();
    try {
      if (!landmarker) throw new Error("not ready");
      let ts = Math.max(msg.ts, lastTs + 1);
      lastTs = ts;
      const res = landmarker.detectForVideo(bitmap, ts);
      const faces = res.faceLandmarks || [];
      const primaryIdx = faces.length
        ? faces.map((f, i) => ({ i, a: bboxOf(f).w * bboxOf(f).h })).sort((a, b) => b.a - a.a)[0].i
        : -1;
      const out: FrameResult = {
        ts: msg.ts,
        faceCount: faces.length,
        faces: faces.map((f) => bboxOf(f)),
        face:
          primaryIdx >= 0
            ? faceDataFrom(
                faces[primaryIdx],
                res.facialTransformationMatrixes?.[primaryIdx]?.data ?? null,
                res.faceBlendshapes?.[primaryIdx]?.categories,
              )
            : null,
        brightness: brightnessOf(bitmap),
        procMs: 0,
      };
      if (msg.wantLandmarks && primaryIdx >= 0) {
        const lm = faces[primaryIdx];
        out.landmarks = DEBUG_POINTS.filter((i) => i < lm.length).map((i) => [lm[i].x, lm[i].y]);
      }
      if (msg.runPhone) out.phone = await detectPhone(bitmap);
      out.procMs = performance.now() - t0;
      self.postMessage({ type: "result", id: msg.id, result: out });
    } catch (err) {
      self.postMessage({ type: "result", id: msg.id, error: String(err) });
    } finally {
      bitmap.close();
    }
  }
};
