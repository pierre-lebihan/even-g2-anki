import type { Card } from '../types';

export const G2_IMAGE_WIDTH = 200;
export const G2_IMAGE_HEIGHT = 100;

const textBitmapCache = new Map<string, Promise<{ pngBytes: Uint8Array; dataUrl: string }>>();

/**
 * Detect whether a card side needs crisp Canvas PNG rendering on Even G2
 * (e.g. combining diacritics like ш̲ / m̅, rare/IPA/cursive Unicode glyphs like ƨ,
 * or explicit italic HTML styling on that specific side).
 */
export function needsBitmapRender(text: string, isItalic?: boolean): boolean {
  if (!text) return false;
  if (isItalic) return true;

  // Combining diacritical marks (e.g., macron/underline on Bulgarian cursive m̅ / ш̲)
  if (/[\u0300-\u036F]/.test(text)) return true;

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    // Allow standard ASCII, whitespace, Latin-1 / Latin Extended-A (French/EU accents),
    // standard Cyrillic (U+0400..U+045F), and common punctuation/arrows/bullets.
    const isBasicAscii = cp >= 0x20 && cp <= 0x7e;
    const isWhitespace = cp === 0x0a || cp === 0x0d || cp === 0x09;
    const isLatinAccents = cp >= 0x00a0 && cp <= 0x017f;
    const isStandardCyrillic = cp >= 0x0400 && cp <= 0x045f;
    const isCommonPunct =
      (cp >= 0x2000 && cp <= 0x206f) ||
      (cp >= 0x2190 && cp <= 0x21ff) ||
      (cp >= 0x2500 && cp <= 0x257f);

    if (!isBasicAscii && !isWhitespace && !isLatinAccents && !isStandardCyrillic && !isCommonPunct) {
      return true;
    }
  }

  return false;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/**
 * Render text into a 200x100 monochrome PNG for Even G2 `ImageContainerProperty`.
 * Results are cached in memory so repeated / prefetched cards are served instantly.
 */
export function renderTextToG2Png(
  text: string,
  options: { italic?: boolean; width?: number; height?: number } = {},
): Promise<{ pngBytes: Uint8Array; dataUrl: string }> {
  const width = options.width ?? G2_IMAGE_WIDTH;
  const height = options.height ?? G2_IMAGE_HEIGHT;
  const key = `${width}x${height}:${options.italic ? 'i' : 'n'}:${text}`;
  const cached = textBitmapCache.get(key);
  if (cached) return cached;

  const job = (async () => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { pngBytes: new Uint8Array(0), dataUrl: '' };
    }

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const padX = 10;
    const padY = 8;
    const maxWidth = width - padX * 2;
    const maxHeight = height - padY * 2;
    const fontPrefix = options.italic ? 'italic ' : '';
    const fontFamily =
      '"Segoe UI", "DejaVu Sans", "Noto Sans", "Helvetica Neue", Arial, sans-serif';

    let chosenSize = 16;
    let chosenLines: string[] = [text];

    for (const size of [44, 34, 26, 20, 16]) {
      ctx.font = `${fontPrefix}${size}px ${fontFamily}`;
      const lines = wrapLines(ctx, text, maxWidth);
      const lineHeight = Math.round(size * 1.22);
      const fitsHeight = lines.length * lineHeight <= maxHeight;
      const fitsWidth = lines.every((line) => ctx.measureText(line).width <= maxWidth);
      chosenSize = size;
      chosenLines = lines;
      if (fitsHeight && fitsWidth) {
        break;
      }
    }

    ctx.font = `${fontPrefix}${chosenSize}px ${fontFamily}`;
    const lineHeight = Math.round(chosenSize * 1.22);
    const totalHeight = chosenLines.length * lineHeight;
    let y = Math.round((height - totalHeight) / 2 + lineHeight / 2);

    for (const line of chosenLines) {
      ctx.fillText(line, Math.round(width / 2), y, maxWidth);
      y += lineHeight;
    }

    const dataUrl = canvas.toDataURL('image/png');
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    );
    const pngBytes = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array(0);
    return { pngBytes, dataUrl };
  })();

  textBitmapCache.set(key, job);
  job.catch(() => textBitmapCache.delete(key));
  if (textBitmapCache.size > 60) {
    const firstKey = textBitmapCache.keys().next().value;
    if (firstKey) textBitmapCache.delete(firstKey);
  }
  return job;
}

/** Max Even G2 image container size (SDK: width 20..288, height 20..144). */
export const G2_PHOTO_WIDTH = 288;
export const G2_PHOTO_HEIGHT = 144;

const photoCache = new Map<string, Promise<{ pngBytes: Uint8Array; dataUrl: string }>>();

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Image illisible: ${src}`));
    img.src = src;
  });
}

async function fetchAsObjectUrl(url: string): Promise<{ objectUrl: string; isSvg: boolean }> {
  const res = await fetch(url, { method: 'GET' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let blob = await res.blob();
  const isSvg = /svg/i.test(blob.type) || /\.svg(\?|$)/i.test(url);
  if (isSvg && !/svg/i.test(blob.type)) {
    blob = new Blob([await blob.text()], { type: 'image/svg+xml' });
  }
  return { objectUrl: URL.createObjectURL(blob), isSvg };
}

/**
 * Load a card image (PNG/JPG/SVG/WEBP…) and convert it into a high-contrast greyscale PNG
 * sized for the Even G2 image container. Mostly-bright images (white map backgrounds) are
 * inverted so the background stays dark (= transparent on the glasses).
 */
export function renderImageUrlToG2Png(
  url: string,
  options: { width?: number; height?: number } = {},
): Promise<{ pngBytes: Uint8Array; dataUrl: string }> {
  const width = options.width ?? G2_PHOTO_WIDTH;
  const height = options.height ?? G2_PHOTO_HEIGHT;
  const key = `${width}x${height}:${url}`;
  const cached = photoCache.get(key);
  if (cached) return cached;

  const job = (async () => {
    const { objectUrl, isSvg } = await fetchAsObjectUrl(url);
    try {
      const img = await loadImageElement(objectUrl);
      let srcW = img.naturalWidth || img.width;
      let srcH = img.naturalHeight || img.height;
      if (!srcW || !srcH) {
        srcW = isSvg ? 300 : width;
        srcH = isSvg ? 200 : height;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas indisponible');

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
      const scale = Math.min(width / srcW, height / srcH);
      const drawW = Math.max(1, Math.round(srcW * scale));
      const drawH = Math.max(1, Math.round(srcH * scale));
      const dx = Math.round((width - drawW) / 2);
      const dy = Math.round((height - drawH) / 2);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, dx, dy, drawW, drawH);

      const imageData = ctx.getImageData(0, 0, width, height);
      const px = imageData.data;
      const lum = new Float32Array(width * height);
      let sum = 0;
      let count = 0;
      let minL = 1;
      let maxL = 0;
      for (let i = 0, p = 0; i < px.length; i += 4, p += 1) {
        const a = px[i + 3] / 255;
        const l = ((0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255) * a;
        lum[p] = l;
        const x = p % width;
        const y = Math.floor(p / width);
        if (x >= dx && x < dx + drawW && y >= dy && y < dy + drawH) {
          sum += l;
          count += 1;
          if (l < minL) minL = l;
          if (l > maxL) maxL = l;
        }
      }
      const mean = count > 0 ? sum / count : 0;
      const invert = mean > 0.55;
      const range = Math.max(0.15, maxL - minL);

      for (let i = 0, p = 0; i < px.length; i += 4, p += 1) {
        const x = p % width;
        const y = Math.floor(p / width);
        const inside = x >= dx && x < dx + drawW && y >= dy && y < dy + drawH;
        let v = 0;
        if (inside) {
          let n = (lum[p] - minL) / range;
          if (invert) n = 1 - n;
          n = Math.min(1, Math.max(0, n));
          // Slight gamma lift so mid-greys stay visible on the green micro-LED
          v = Math.round(Math.pow(n, 0.8) * 255);
        }
        px[i] = v;
        px[i + 1] = v;
        px[i + 2] = v;
        px[i + 3] = 255;
      }
      ctx.putImageData(imageData, 0, 0);

      // Thin frame so flags with dark stripes keep a visible outline
      ctx.strokeStyle = '#808080';
      ctx.lineWidth = 1;
      ctx.strokeRect(dx + 0.5, dy + 0.5, Math.max(1, drawW - 1), Math.max(1, drawH - 1));

      const dataUrl = canvas.toDataURL('image/png');
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      const pngBytes = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array(0);
      return { pngBytes, dataUrl };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  })();

  photoCache.set(key, job);
  job.catch(() => photoCache.delete(key));
  if (photoCache.size > 40) {
    const firstKey = photoCache.keys().next().value;
    if (firstKey) photoCache.delete(firstKey);
  }
  return job;
}

function truncateForPrefetch(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Pre-render and cache upcoming cards' images and special-glyph bitmaps in the background
 * so PNG bytes are already ready in memory when the user flips or advances.
 */
export function prefetchCardsForG2(cards: Card[]): void {
  for (const card of cards) {
    const frontUrl = card.frontImages?.[0];
    const backUrl = card.backImages?.[0];
    if (frontUrl) {
      void renderImageUrlToG2Png(frontUrl).catch(() => {});
    }
    if (backUrl && backUrl !== frontUrl) {
      void renderImageUrlToG2Png(backUrl).catch(() => {});
    }
    if (!frontUrl && needsBitmapRender(card.front, card.frontItalic)) {
      void renderTextToG2Png(truncateForPrefetch(card.front, 120), {
        italic: Boolean(card.frontItalic),
      }).catch(() => {});
    }
    if (!backUrl && !frontUrl && needsBitmapRender(card.back, card.backItalic)) {
      const combined =
        card.front.length <= 24 && card.back.length <= 40
          ? `${card.front}\n${card.back}`
          : truncateForPrefetch(card.back, 120);
      void renderTextToG2Png(combined, {
        italic: Boolean(card.backItalic),
      }).catch(() => {});
    }
  }
}
