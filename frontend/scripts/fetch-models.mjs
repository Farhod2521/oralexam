// MediaPipe va COCO-SSD modellarini public/models ga yuklaydi (bir marta).
// Maktab tarmog'ida CDN bloklangan bo'lsa ham tizim ishlashi uchun.
//   node scripts/fetch-models.mjs
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "models");
mkdirSync(join(out, "mediapipe-wasm"), { recursive: true });
mkdirSync(join(out, "coco-ssd"), { recursive: true });

async function download(url, dest) {
  if (existsSync(dest)) {
    console.log("bor:", dest.replace(root, "."));
    return;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  console.log("yuklandi:", dest.replace(root, "."));
}

// 1) MediaPipe wasm — node_modules'dan nusxa
const wasmSrc = join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");
for (const f of readdirSync(wasmSrc)) copyFileSync(join(wasmSrc, f), join(out, "mediapipe-wasm", f));
console.log("mediapipe wasm nusxalandi");

// 2) Face Landmarker modeli
await download(
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  join(out, "face_landmarker.task"),
);

// 3) COCO-SSD (lite_mobilenet_v2)
const cocoBase = "https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/";
const modelJsonPath = join(out, "coco-ssd", "model.json");
await download(cocoBase + "model.json", modelJsonPath);
const { readFileSync } = await import("node:fs");
const manifest = JSON.parse(readFileSync(modelJsonPath, "utf8"));
for (const group of manifest.weightsManifest || []) {
  for (const p of group.paths) await download(cocoBase + p, join(out, "coco-ssd", p));
}
console.log("Modellar tayyor.");
