/**
 * Client-side image preparation before upload (S-15).
 *
 * Why in the browser: reduce upload/verification work while the API independently validates bytes. The server limits (10 MiB, 20 megapixels,
 * 8192 px, PNG/JPEG/WebP) stay as the safety net. We shrink big photos so the upload is faster and the stored bytes smaller,
 * and the re-encode also drops EXIF (GPS, camera, timestamps) as a side effect.
 *
 * `decide` and the header readers are pure so they can be tested with fake sizes; `prepareImage` wires them to injectable
 * browser pieces (`ImageEnv`) so tests can run the whole flow with fake bitmaps. It has no imports, so node:test can run it directly.
 */

export const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AcceptedType = (typeof ACCEPTED_TYPES)[number];

export const SERVER_MAX_BYTES = 10 * 1024 * 1024;
export const SERVER_MAX_PIXELS = 20_000_000;
export const SERVER_MAX_SIDE = 8192;
/** Largest file we are willing to read in the browser, even though the upload itself is capped at 10 MiB. */
export const INPUT_MAX_BYTES = 40 * 1024 * 1024;
export const LONGEST_SIDE = 2560;
export const SKIP_UNDER_BYTES = 300 * 1024;
export const MIN_SAVING = 0.1;
export const WEBP_QUALITY = 0.82;
export const JPEG_QUALITY = 0.85;
const RETRY_QUALITIES = [0.7, 0.55];

export type PrepareFailure = 'unsupported-type' | 'too-large-input' | 'too-many-pixels' | 'still-too-large' | 'unreadable' | 'conversion-required' | 'hidden-details';
export class PrepareError extends Error {
  readonly reason: PrepareFailure;
  constructor(reason: PrepareFailure, message: string) { super(message); this.name = 'PrepareError'; this.reason = reason; }
}

export interface Source { bytes: number; type: string; width: number; height: number }
export type Decision =
  | { action: 'original'; reason: 'small' }
  | { action: 'encode'; width: number; height: number; resized: boolean };

/** Whether the file can be uploaded as it is, judged only by the server's own limits. */
export function originalFitsServer(s: Source): boolean {
  return (ACCEPTED_TYPES as readonly string[]).includes(s.type) && s.bytes <= SERVER_MAX_BYTES && s.width * s.height <= SERVER_MAX_PIXELS && Math.max(s.width, s.height) <= SERVER_MAX_SIDE;
}

/** Step 1, before any encoding: keep the file untouched, or scale and re-encode it. */
export function decide(s: Source): Decision {
  const longest = Math.max(s.width, s.height);
  if (s.bytes <= SKIP_UNDER_BYTES && longest <= LONGEST_SIDE && originalFitsServer(s)) return { action: 'original', reason: 'small' };
  if (longest <= LONGEST_SIDE) return { action: 'encode', width: s.width, height: s.height, resized: false };
  const scale = LONGEST_SIDE / longest;
  return { action: 'encode', width: Math.max(1, Math.round(s.width * scale)), height: Math.max(1, Math.round(s.height * scale)), resized: true };
}

/** Step 2, after encoding: is the result worth uploading instead of the original? */
export function chooseResult(s: Source, resultBytes: number, resized: boolean): 'result' | 'original' {
  if (resultBytes > SERVER_MAX_BYTES) return 'original'; // caller treats an unusable original as a failure
  if (resized) return resultBytes < s.bytes || !originalFitsServer(s) ? 'result' : 'original';
  if (!originalFitsServer(s)) return 'result';
  return resultBytes <= s.bytes * (1 - MIN_SAVING) ? 'result' : 'original';
}

export function extensionFor(type: string): string { return type === 'image/webp' ? 'webp' : type === 'image/jpeg' ? 'jpg' : 'png'; }
/** Keeps the base name and swaps the extension so it matches the bytes (the server checks the real content). */
export function renameFor(filename: string, type: string): string {
  const base = filename.replace(/[\\/]/g, '_').replace(/\.[A-Za-z0-9]{1,5}$/, '').trim() || 'image';
  return `${base.slice(0, 240)}.${extensionFor(type)}`;
}

/** Reads width and height from the first bytes of a PNG, JPEG or WebP without decoding it. Returns null when not found. */
export function readDimensions(b: Uint8Array): { width: number; height: number } | null {
  const u16 = (o: number) => (b[o]! << 8) | b[o + 1]!;
  const u32 = (o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: u32(16), height: u32(20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) { o += 1; continue; }
      const marker = b[o + 1]!;
      if (marker === 0xff) { o += 1; continue; }
      if (marker >= 0xd0 && marker <= 0xd9 || marker === 0x01) { o += 2; continue; }
      const length = u16(o + 2);
      if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: u16(o + 5), width: u16(o + 7) };
      o += 2 + length;
    }
    return null;
  }
  const tag = (o: number) => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);
  if (b.length >= 30 && tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    const kind = tag(12);
    if (kind === 'VP8X') return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
    if (kind === 'VP8L') { const v = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24); return { width: (v & 0x3fff) + 1, height: ((v >>> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8 ') return { width: (b[26]! | (b[27]! << 8)) & 0x3fff, height: (b[28]! | (b[29]! << 8)) & 0x3fff };
  }
  return null;
}

/** Read the JPEG frame's component count without decoding pixels. No result authorizes server admission. */
export function readJpegComponents(bytes: Uint8Array): number | null {
  if(bytes[0]!==0xff||bytes[1]!==0xd8)return null;
  let offset=2;
  while(offset+1<bytes.length){
    if(bytes[offset++]!==0xff)return null;
    while(bytes[offset]===0xff)offset++;
    const marker=bytes[offset++];
    if(marker===undefined||marker===0xda||marker===0xd9)return null;
    if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
    if(offset+2>bytes.length)return null;
    const size=(bytes[offset]!<<8)|bytes[offset+1]!;
    if(size<2||offset+size>bytes.length)return null;
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return size>=8?bytes[offset+7]??null:null;
    offset+=size;
  }
  return null;
}

/** True for a WebP whose VP8X header sets the animation flag (bit 1 of the flags byte). createImageBitmap would keep only the first frame. */
export function isAnimatedWebp(b: Uint8Array): boolean {
  const tag = (o: number) => String.fromCharCode(b[o] ?? 0, b[o + 1] ?? 0, b[o + 2] ?? 0, b[o + 3] ?? 0);
  return b.length >= 21 && tag(0) === 'RIFF' && tag(8) === 'WEBP' && tag(12) === 'VP8X' && (b[20]! & 0x02) !== 0;
}

/** Where a WebP says it ends. */
const webpEnd = (b: Uint8Array) => { const size = (b[4]! | (b[5]! << 8) | (b[6]! << 16) | (b[7]! << 24)) >>> 0; return 8 + size + (size & 1); };

/** True when the file carries hidden details such as GPS, camera, time or author. Pixels are not decoded. */
export function hasHiddenDetails(b: Uint8Array): boolean {
  const tag = (o: number) => String.fromCharCode(b[o] ?? 0, b[o + 1] ?? 0, b[o + 2] ?? 0, b[o + 3] ?? 0);
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 4 <= b.length) {
      // Not laid out as expected, so nothing can be promised about what follows.
      if (b[o] !== 0xff) return true;
      const marker = b[o + 1]!;
      if (marker === 0xff) { o += 1; continue; }
      // Anything after the end of the picture may be a second picture or a video with its own details.
      if (marker === 0xd9) return o + 2 < b.length;
      if (marker === 0xda) {
        // Skip the picture data to the next real marker: details may also sit between two scans.
        o += 2 + ((b[o + 2]! << 8) | b[o + 3]!);
        while (o + 1 < b.length && !(b[o] === 0xff && b[o + 1] !== 0 && !(b[o + 1]! >= 0xd0 && b[o + 1]! <= 0xd7))) o += 1;
        if (o + 2 === b.length && b[o + 1] === 0xd9) return false;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { o += 2; continue; }
      // APP1 holds EXIF and XMP, APP13 holds IPTC, COM is free text.
      if (marker === 0xe1 || marker === 0xed || marker === 0xfe) return true;
      o += 2 + ((b[o + 2]! << 8) | b[o + 3]!);
    }
    return false;
  }
  if (b[0] === 0x89 && tag(1).startsWith('PNG')) {
    for (let o = 8; o + 8 <= b.length;) {
      if (['eXIf', 'tEXt', 'zTXt', 'iTXt'].includes(tag(o + 4))) return true;
      if (tag(o + 4) === 'IEND') return o + 12 < b.length;
      o += 12 + (((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0);
    }
    return false;
  }
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    if (webpEnd(b) < b.length) return true;
    for (let o = 12; o + 8 <= b.length;) {
      if (['EXIF', 'XMP '].includes(tag(o))) return true;
      const size = (b[o + 4]! | (b[o + 5]! << 8) | (b[o + 6]! << 16) | (b[o + 7]! << 24)) >>> 0;
      o += 8 + size + (size & 1);
    }
  }
  return false;
}

/** An animated WebP without its hidden details; every frame stays as it was. Null when the file is not laid out as expected. */
export function withoutHiddenDetails(file: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (webpEnd(file) > file.length) return null;
  const b = file.subarray(0, webpEnd(file)); // drops anything after the picture
  const tag = (o: number) => String.fromCharCode(b[o] ?? 0, b[o + 1] ?? 0, b[o + 2] ?? 0, b[o + 3] ?? 0);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  const kept: Uint8Array[] = [];
  for (let o = 12; o < b.length;) {
    if (o + 8 > b.length) return null;
    const size = (b[o + 4]! | (b[o + 5]! << 8) | (b[o + 6]! << 16) | (b[o + 7]! << 24)) >>> 0;
    const end = o + 8 + size + (size & 1);
    if (end > b.length) return null;
    if (!['EXIF', 'XMP '].includes(tag(o))) {
      const chunk = b.slice(o, end);
      // The header says which kinds of details follow. They are gone, so its two bits go too.
      if (tag(o) === 'VP8X') chunk[8] = chunk[8]! & ~0x0c;
      kept.push(chunk);
    }
    o = end;
  }
  const length = kept.reduce((sum, chunk) => sum + chunk.length, 12);
  const out = new Uint8Array(length); out.set(b.subarray(0, 12)); new DataView(out.buffer).setUint32(4, length - 8, true);
  let at = 12; for (const chunk of kept) { out.set(chunk, at); at += chunk.length; }
  return hasHiddenDetails(out) ? null : out;
}

/** The alpha check only needs a sample, so it never reads more than this many pixels per side. */
export const ALPHA_SAMPLE_SIDE = 256;
export function alphaSampleSize(width: number, height: number): { width: number; height: number } {
  const k = Math.min(1, ALPHA_SAMPLE_SIDE / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

export interface Bitmap { width: number; height: number; close?: () => void }
export interface ImageEnv {
  /** Decodes with EXIF orientation applied (createImageBitmap with imageOrientation 'from-image'). */
  decode(file: Blob): Promise<Bitmap>;
  /** Draws the bitmap at the given size and returns whether any pixel is not fully opaque. */
  hasAlpha(bitmap: Bitmap, width: number, height: number): Promise<boolean>;
  /** Draws at the given size (high-quality smoothing) and encodes. May return a different type than asked (Safari ignores WebP). */
  encode(bitmap: Bitmap, width: number, height: number, type: string, quality: number): Promise<Blob | null>;
  sha256(bytes: ArrayBuffer): Promise<string>;
}

export interface Prepared {
  blob: Blob;
  filename: string;
  contentType: AcceptedType;
  byteLength: number;
  sha256: string;
  width: number | null;
  height: number | null;
  /** What happened, for the per-file note in the UI. */
  outcome: 'optimised' | 'unchanged' | 'fallback';
  originalBytes: number;
  note: string;
}

const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Compresses when it helps; never blocks the upload on a compression problem. Throws PrepareError only for files that cannot be uploaded at all. */
export async function prepareImage(file: File, env: ImageEnv): Promise<Prepared> {
  if (!(ACCEPTED_TYPES as readonly string[]).includes(file.type)) throw new PrepareError('unsupported-type', 'Only PNG, JPEG and WebP images can be added.');
  if (file.size > INPUT_MAX_BYTES) throw new PrepareError('too-large-input', 'This file is too large to prepare in the browser (over 40 MB).');

  let requiresColorConversion=false;
  let cleanse=false;
  const keep = async (note: string, outcome: Prepared['outcome'], dims: { width: number; height: number } | null): Promise<Prepared> => {
    if(requiresColorConversion)throw new PrepareError('conversion-required','This JPEG needs color conversion. Export an RGB JPEG or PNG, or try a browser that can convert this image.');
    // The original is never sent while it still says where or when it was taken.
    if(cleanse)throw new PrepareError('hidden-details','This photo holds hidden details, such as where it was taken, and this browser could not remove them. Take a screenshot of the photo and add that instead.');
    if (file.size > SERVER_MAX_BYTES) throw new PrepareError('still-too-large', 'This image is over 10 MB and could not be made smaller. Try a smaller image.');
    const sha = await env.sha256(await file.arrayBuffer());
    return { blob: file, filename: file.name, contentType: file.type as AcceptedType, byteLength: file.size, sha256: sha, width: dims?.width ?? null, height: dims?.height ?? null, outcome, originalBytes: file.size, note };
  };

  cleanse=hasHiddenDetails(new Uint8Array(await file.arrayBuffer()));
  // Cheap header read first, so a 40-megapixel file is refused before we decode it.
  const head = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
  if(file.type==='image/jpeg'){
    let components=readJpegComponents(head);
    // A valid frame may follow large bounded metadata segments beyond the cheap header read.
    if(components===null&&head[0]===0xff&&head[1]===0xd8&&file.size>head.length)components=readJpegComponents(new Uint8Array(await file.arrayBuffer()));
    requiresColorConversion=components!==null&&components!==1&&components!==3;
  }
  const known = readDimensions(head);
  if (known && known.width * known.height > SERVER_MAX_PIXELS) throw new PrepareError('too-many-pixels', `This image is ${(known.width * known.height / 1e6).toFixed(0)} megapixels. The limit is 20.`);

  // Re-encoding would flatten an animation to one frame: keep the original, or refuse when it cannot be uploaded as is.
  if (file.type === 'image/webp' && isAnimatedWebp(head)) {
    if (file.size > SERVER_MAX_BYTES) throw new PrepareError('still-too-large', 'This animated image is over 10 MB. Animated images are uploaded as they are, so try a smaller one.');
    if (cleanse) {
      const clean = withoutHiddenDetails(new Uint8Array(await file.arrayBuffer()));
      if (!clean) return await keep('', 'unchanged', known);
      return { blob: new Blob([clean], { type: file.type }), filename: file.name, contentType: 'image/webp', byteLength: clean.length, sha256: await env.sha256(clean.buffer), width: known?.width ?? null, height: known?.height ?? null, outcome: 'optimised', originalBytes: file.size, note: `${mb(clean.length)}, animated; hidden photo details removed` };
    }
    return await keep(`${mb(file.size)}, animated; uploading the original`, 'unchanged', known);
  }

  let bitmap: Bitmap | null = null;
  try {
    bitmap = await env.decode(file);
    const source: Source = { bytes: file.size, type: file.type, width: bitmap.width, height: bitmap.height };
    if (source.width * source.height > SERVER_MAX_PIXELS) throw new PrepareError('too-many-pixels', `This image is ${(source.width * source.height / 1e6).toFixed(0)} megapixels. The limit is 20.`);
    const initialPlan = decide(source);
    // A small photo is normally sent as it is, unless that would share where and when it was taken.
    const plan:Decision = (requiresColorConversion||cleanse)&&initialPlan.action==='original'
      ?{action:'encode',width:source.width,height:source.height,resized:false}:initialPlan;
    if (plan.action === 'original') return await keep(`${mb(file.size)}, already small`, 'unchanged', source);

    const alpha = file.type !== 'image/jpeg' && (await env.hasAlpha(bitmap, plan.width, plan.height));
    const attempts: Array<[string, number]> = [['image/webp', WEBP_QUALITY], ...RETRY_QUALITIES.map((q): [string, number] => ['image/webp', q])];
    let result: Blob | null = null;
    for (const [type, quality] of attempts) {
      let out = await env.encode(bitmap, plan.width, plan.height, type, quality);
      // Browsers without a WebP encoder hand back PNG: use JPEG for opaque images, and PNG only when alpha must survive.
      if (out && out.type !== 'image/webp') {
        if (!alpha) out = await env.encode(bitmap, plan.width, plan.height, 'image/jpeg', JPEG_QUALITY);
        else if (out.type !== 'image/png') out = null;
      }
      if (out && (ACCEPTED_TYPES as readonly string[]).includes(out.type)) { result = out; if (out.size <= SERVER_MAX_BYTES || out.type === 'image/png') break; }
    }
    if (!result) return await keep(`${mb(file.size)}, could not optimise; uploading the original`, 'fallback', source);

    if (!requiresColorConversion && !cleanse && chooseResult(source, result.size, plan.resized) === 'original') {
      return await keep(`${mb(file.size)}, already efficient`, 'unchanged', source);
    }
    if (result.size > SERVER_MAX_BYTES) throw new PrepareError('still-too-large', 'This image is still over 10 MB after optimising. Try a smaller image.');
    const sha = await env.sha256(await result.arrayBuffer());
    const type = result.type as AcceptedType;
    return { blob: result, filename: renameFor(file.name, type), contentType: type, byteLength: result.size, sha256: sha, width: plan.width, height: plan.height, outcome: 'optimised', originalBytes: file.size, note: result.size < file.size ? `Optimised ${mb(file.size)} → ${mb(result.size)}` : `${mb(result.size)}, hidden photo details removed` };
  } catch (error) {
    if (error instanceof PrepareError) throw error;
    // Decode or encode trouble must not block the upload: send the original if the server could take it.
    try { return await keep(`${mb(file.size)}, could not optimise; uploading the original`, 'fallback', known); }
    catch (inner) { if (inner instanceof PrepareError) throw inner; throw new PrepareError('unreadable', 'This file could not be read as an image.'); }
  } finally {
    bitmap?.close?.();
  }
}

/** The real browser pieces. createImageBitmap decodes off the main thread; OffscreenCanvas encodes asynchronously. Images are prepared one at a time by the caller. */
export const browserEnv: ImageEnv = {
  decode: (file) => createImageBitmap(file, { imageOrientation: 'from-image' }),
  async hasAlpha(bitmap, width, height) {
    // Sample a downscaled copy (at most 256 px a side): a transparent edge or hole still shows up, and the buffer stays at ~256 KB.
    const size = alphaSampleSize(width, height);
    const canvas = makeCanvas(size.width, size.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null;
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bitmap as ImageBitmap, 0, 0, size.width, size.height);
    const data = ctx.getImageData(0, 0, size.width, size.height).data;
    for (let i = 3; i < data.length; i += 4) if (data[i]! < 255) return true;
    return false;
  },
  async encode(bitmap, width, height, type, quality) {
    const canvas = makeCanvas(width, height);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); }
    ctx.drawImage(bitmap as ImageBitmap, 0, 0, width, height);
    if ('convertToBlob' in canvas) return (canvas as OffscreenCanvas).convertToBlob({ type, quality });
    return new Promise<Blob | null>((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, type, quality));
  },
  async sha256(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  },
};

function makeCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas'); c.width = width; c.height = height; return c;
}
