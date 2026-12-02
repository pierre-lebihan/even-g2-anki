export const G2_IMAGE_WIDTH = 200;
export const G2_IMAGE_HEIGHT = 100;

/**
 * Detect whether a card text needs crisp Canvas PNG rendering on Even G2
 * (e.g. combining diacritics like ш̲ / m̅, rare/IPA/cursive Unicode glyphs like ƨ / ŭ,
 * or italic/cursive styling).
 */
export function needsBitmapRender(text: string, isItalic?: boolean): boolean {
  if (!text) return false;
  if (isItalic) return true;
  if (/\(cursive\)/i.test(text)) return true;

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
 */
export async function renderTextToG2Png(
  text: string,
  options: { italic?: boolean; width?: number; height?: number } = {},
): Promise<{ pngBytes: Uint8Array; dataUrl: string }> {
  const width = options.width ?? G2_IMAGE_WIDTH;
  const height = options.height ?? G2_IMAGE_HEIGHT;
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
}
