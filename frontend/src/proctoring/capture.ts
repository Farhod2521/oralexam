// Video elementdan kichik JPEG surat olish.
export function captureCanvas(video: HTMLVideoElement, width: number): HTMLCanvasElement | null {
  if (!video.videoWidth) return null;
  const h = Math.round((video.videoHeight / video.videoWidth) * width);
  const c = document.createElement("canvas");
  c.width = width;
  c.height = h;
  c.getContext("2d")!.drawImage(video, 0, 0, width, h);
  return c;
}

export function captureBlob(video: HTMLVideoElement, width = 480, quality = 0.7): Promise<Blob | null> {
  const c = captureCanvas(video, width);
  if (!c) return Promise.resolve(null);
  return new Promise((resolve) => c.toBlob((b) => resolve(b), "image/jpeg", quality));
}

/** Data channel orqali yuborish uchun juda kichik surat (~4–8 KB). */
export function captureThumb(video: HTMLVideoElement, width = 160, quality = 0.5): string | undefined {
  const c = captureCanvas(video, width);
  return c ? c.toDataURL("image/jpeg", quality) : undefined;
}
