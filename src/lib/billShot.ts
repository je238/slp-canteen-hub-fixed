// Free, on-phone reading of a SCREENSHOT of a computer-made bill (the PDF a
// vendor sent on WhatsApp, captured instead of shared). Camera photos of
// paper are never tried here: on 53 real ones the free reader managed one,
// so they go straight to the paid scanner with no extra wait.
//
// A screenshot is told apart from a photo by its background: most of a
// screenshot is pure white, while paper under a phone camera never is
// (tested: screenshots 57–83% white, photos 0%).
//
// The text is read with Tesseract, first as it is, then (if that fails) after enlarging it 3x and
// stretching its contrast, then goes through the same check as a PDF: every
// row must satisfy qty x rate = amount and the rows must add up to a total
// printed on the bill. On 7 real screenshots: 5 read correctly, 2 handed to
// the scanner, none accepted wrongly.
import { parseBillText, lastParseNote, type LocalBill } from "@/lib/billPdf";

export let lastShotNote = "";

const loadImage = (base64: string, mimeType: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `data:${mimeType};base64,${base64}`;
  });

/** Share of near-white pixels, sampled at 400 px wide. */
function whiteShare(img: HTMLImageElement): number {
  const w = 400, h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let white = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] >= 245 && d[i + 1] >= 245 && d[i + 2] >= 245) white++;
  return white / (w * h);
}

/** Enlarged, grey, contrast-stretched copy for the reader. */
function prepare(img: HTMLImageElement): HTMLCanvasElement {
  const scale = Math.min(3, 2500 / img.naturalWidth);
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, w, h);
  const im = ctx.getImageData(0, 0, w, h), d = im.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    d[i] = g; if (g < lo) lo = g; if (g > hi) hi = g;
  }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.round(((d[i] - lo) * 255) / span);
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(im, 0, 0);
  return c;
}

export async function looksLikeScreenshot(base64: string, mimeType: string): Promise<boolean> {
  try {
    const ws = whiteShare(await loadImage(base64, mimeType));
    lastShotNote = `safed ${Math.round(ws * 100)}%`;
    return ws >= 0.45;
  } catch {
    return false;
  }
}

/** Read a bill screenshot for free. Null means: send it to the scanner. */
export async function readScreenshotBill(base64: string, mimeType: string): Promise<LocalBill | null> {
  let worker: any = null;
  try {
    const img = await loadImage(base64, mimeType);
    const ws = whiteShare(img);
    lastShotNote = `safed ${Math.round(ws * 100)}%`;
    if (ws < 0.45) return null;
    const Tesseract = (await import("tesseract.js")).default;
    worker = await Tesseract.createWorker("eng");
    await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" } as any);
    // The picture as it is reads best most of the time; the enlarged,
    // contrast-stretched copy rescues some of the rest.
    const first = parseBillText((await worker.recognize(img)).data.text || "");
    if (first) return first;
    const n1 = lastParseNote;
    const second = parseBillText((await worker.recognize(prepare(img))).data.text || "");
    lastShotNote += ` · pehli baar: ${n1} · doosri baar: ${lastParseNote}`;
    return second;
  } catch {
    return null;
  } finally {
    worker?.terminate?.();
  }
}
