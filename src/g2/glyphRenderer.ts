import type { Card, ImageOcclusionShape } from '../types';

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

export interface RenderOcclusionOptions {
  activeOrd: number;
  shapes: ImageOcclusionShape[];
  reveal: boolean;
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-4) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-4 ? d / max : 0;
  return [h, s, max];
}

/**
 * Map flag colors to distinct brightness + heraldic hatching patterns so Red, Green,
 * Blue, Yellow, White and Black stay unmistakably distinguishable on monochrome G2.
 */
function flagPixelToG2(r: number, g: number, b: number, a: number, x: number, y: number): number {
  if (a < 20) return 0;
  const [h, s, v] = rgbToHsv(r, g, b);
  if (v < 0.18) return 10; // Black
  if (s < 0.22) {
    return v > 0.78 ? 255 : Math.round(v * 235); // White / Grey
  }
  // Yellow / Gold: very bright with subtle stipple
  if (h >= 38 && h < 72) {
    return x % 4 === 0 && y % 4 === 0 ? 195 : 240;
  }
  // Orange: bright-medium with fine dots
  if (h >= 18 && h < 38) {
    return (x + y) % 3 === 0 ? 130 : 195;
  }
  // Red: solid medium-bright fill
  if (h < 18 || h >= 335) {
    return 155;
  }
  // Green: diagonal stripes ///
  if (h >= 72 && h < 165) {
    return (x + y) % 5 < 2 ? 210 : 45;
  }
  // Blue / Cyan: horizontal stripes ===
  if (h >= 165 && h < 265) {
    return y % 4 < 2 ? 120 : 20;
  }
  // Purple / Magenta: crosshatch xxx
  return (x + y) % 5 === 0 || (x - y + 1000) % 5 === 0 ? 175 : 35;
}

/**
 * Load a card image (PNG/JPG/SVG/WEBP…) and convert it into a high-contrast greyscale PNG
 * sized for the Even G2 image container.
 * - Flag images use heraldic color-to-pattern mapping so colors remain distinguishable in monochrome.
 * - Image Occlusion cards draw masks on Recto and auto-zoom into the revealed box on Verso.
 * - Standard maps invert bright white backgrounds so lines/text pop on the transparent G2 display.
 */
export function renderImageUrlToG2Png(
  url: string,
  options: { width?: number; height?: number; occlusion?: RenderOcclusionOptions } = {},
): Promise<{ pngBytes: Uint8Array; dataUrl: string }> {
  const width = options.width ?? G2_PHOTO_WIDTH;
  const height = options.height ?? G2_PHOTO_HEIGHT;
  const occ = options.occlusion;
  const occKey = occ ? `:occ-${occ.activeOrd}-${occ.reveal ? 'R' : 'Q'}` : '';
  const key = `${width}x${height}:${url}${occKey}`;
  const cached = photoCache.get(key);
  if (cached) return cached;

  const isFlag = /flag/i.test(url);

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
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      let cropX = 0;
      let cropY = 0;
      let cropW = srcW;
      let cropH = srcH;
      let drawX = 0;
      let drawY = 0;
      let drawW = width;
      let drawH = height;

      const activeShape = occ?.shapes.find((s) => s.ord === occ.activeOrd);
      if (occ?.reveal && activeShape) {
        // Zoom around the revealed occlusion box so small city names are crisp and legible on 288x144
        const targetW = Math.max(activeShape.width * srcW * 3.8, srcW * 0.28);
        const targetH = Math.max(activeShape.height * srcH * 4.5, targetW * (height / width));
        cropW = Math.min(srcW, Math.max(targetW, targetH * (width / height)));
        cropH = Math.min(srcH, cropW * (height / width));
        if (cropH > srcH) {
          cropH = srcH;
          cropW = Math.min(srcW, cropH * (width / height));
        }
        const cx = (activeShape.left + activeShape.width / 2) * srcW;
        const cy = (activeShape.top + activeShape.height / 2) * srcH;
        cropX = Math.max(0, Math.min(srcW - cropW, cx - cropW / 2));
        cropY = Math.max(0, Math.min(srcH - cropH, cy - cropH / 2));

        const scale = Math.min(width / cropW, height / cropH);
        drawW = Math.max(1, Math.round(cropW * scale));
        drawH = Math.max(1, Math.round(cropH * scale));
        drawX = Math.round((width - drawW) / 2);
        drawY = Math.round((height - drawH) / 2);
        ctx.drawImage(img, cropX, cropY, cropW, cropH, drawX, drawY, drawW, drawH);
      } else {
        const scale = Math.min(width / srcW, height / srcH);
        drawW = Math.max(1, Math.round(srcW * scale));
        drawH = Math.max(1, Math.round(srcH * scale));
        drawX = Math.round((width - drawW) / 2);
        drawY = Math.round((height - drawH) / 2);
        ctx.drawImage(img, drawX, drawY, drawW, drawH);
      }

      const imageData = ctx.getImageData(0, 0, width, height);
      const px = imageData.data;

      if (isFlag && !occ) {
        for (let i = 0, p = 0; i < px.length; i += 4, p += 1) {
          const x = p % width;
          const y = Math.floor(p / width);
          const inside = x >= drawX && x < drawX + drawW && y >= drawY && y < drawY + drawH;
          const v = inside ? flagPixelToG2(px[i], px[i + 1], px[i + 2], px[i + 3], x, y) : 0;
          px[i] = v;
          px[i + 1] = v;
          px[i + 2] = v;
          px[i + 3] = 255;
        }
      } else {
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
          if (x >= drawX && x < drawX + drawW && y >= drawY && y < drawY + drawH) {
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
          const inside = x >= drawX && x < drawX + drawW && y >= drawY && y < drawY + drawH;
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
      }
      ctx.putImageData(imageData, 0, 0);

      // Draw Image Occlusion overlays in canvas coordinates
      if (occ) {
        const toCanvasRect = (s: ImageOcclusionShape) => {
          const sx = s.left * srcW;
          const sy = s.top * srcH;
          const sw = s.width * srcW;
          const sh = s.height * srcH;
          const rx = drawX + ((sx - cropX) / cropW) * drawW;
          const ry = drawY + ((sy - cropY) / cropH) * drawH;
          const rw = (sw / cropW) * drawW;
          const rh = (sh / cropH) * drawH;
          return { rx, ry, rw, rh };
        };

        for (const s of occ.shapes) {
          const isActive = s.ord === occ.activeOrd;
          const { rx, ry, rw, rh } = toCanvasRect(s);
          if (rx + rw < 0 || ry + rh < 0 || rx > width || ry > height) continue;

          if (isActive) {
            if (occ.reveal) {
              // Revealed answer: bright thin frame around the text, no fill
              ctx.strokeStyle = '#FFFFFF';
              ctx.lineWidth = 1.5;
              ctx.strokeRect(rx - 1, ry - 1, rw + 2, rh + 2);
            } else {
              // Target mask on question: unmistakable bright white block with dark inner frame
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(rx, ry, Math.max(8, rw), Math.max(6, rh));
              ctx.strokeStyle = '#000000';
              ctx.lineWidth = 1;
              ctx.strokeRect(rx + 1.5, ry + 1.5, Math.max(5, rw - 3), Math.max(3, rh - 3));
            }
          } else if (s.hideAll) {
            // Other hidden labels: solid black box with subtle outline
            ctx.fillStyle = '#000000';
            ctx.fillRect(rx, ry, rw, rh);
            ctx.strokeStyle = '#666666';
            ctx.lineWidth = 1;
            ctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1));
          }
        }
      }

      // Thin frame so flags with dark stripes keep a visible outline
      ctx.strokeStyle = '#808080';
      ctx.lineWidth = 1;
      ctx.strokeRect(drawX + 0.5, drawY + 0.5, Math.max(1, drawW - 1), Math.max(1, drawH - 1));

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
      if (card.imageOcclusion) {
        void renderImageUrlToG2Png(frontUrl, {
          occlusion: { ...card.imageOcclusion, reveal: false },
        }).catch(() => {});
        void renderImageUrlToG2Png(frontUrl, {
          occlusion: { ...card.imageOcclusion, reveal: true },
        }).catch(() => {});
      } else {
        void renderImageUrlToG2Png(frontUrl).catch(() => {});
      }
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
