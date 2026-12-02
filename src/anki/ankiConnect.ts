import type { Card, Deck, Rating } from '../types';

export const DEFAULT_ANKICONNECT_URL = 'http://127.0.0.1:8765';

interface AnkiConnectResponse<T> {
  result: T;
  error: string | null;
}

interface AnkiCardInfo {
  cardId: number;
  deckName: string;
  question: string;
  answer: string;
  reps: number;
  interval: number;
  factor: number;
  lapses: number;
}

const RATING_TO_EASE: Record<Rating, 1 | 2 | 3 | 4> = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4,
};

/**
 * Strip HTML tags, style blocks, and decode common entities so Anki cards
 * render cleanly on the monochrome Even G2 text display.
 */
export function cleanAnkiHtml(raw: string): string {
  const withoutStyle = raw
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\[sound:[^\]]+\]/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n---\n');

  const noTags = withoutStyle.replace(/<[^>]+>/g, '');

  const decoded = noTags
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  return decoded
    .split('\n')
    .map((line) => line.trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .join('\n')
    .trim();
}

/**
 * Parse a standard Anki `.txt` / `.tsv` export (`Front\tBack[\tTags]`).
 * Supports optional `#separator:...` and `#html:...` Anki 2.1.54+ headers.
 */
export function parseAnkiTextExport(content: string, deckName: string): { deck: Deck; cards: Card[] } {
  let separator = '\t';
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const deckId = `import-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const cards: Card[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;

    if (line.startsWith('#')) {
      const lower = line.toLowerCase();
      if (lower.startsWith('#separator:tab')) separator = '\t';
      else if (lower.startsWith('#separator:semicolon')) separator = ';';
      else if (lower.startsWith('#separator:comma')) separator = ',';
      else if (lower.startsWith('#separator:pipe')) separator = '|';
      continue;
    }

    const parts = line.split(separator);
    if (parts.length < 2) continue;

    const front = cleanAnkiHtml(parts[0] ?? '');
    const back = cleanAnkiHtml(parts[1] ?? '');
    if (!front && !back) continue;

    const tags = parts[2]
      ? parts[2]
          .split(/\s+/)
          .map((t) => t.trim())
          .filter(Boolean)
      : undefined;

    cards.push({
      id: `${deckId}-c${cards.length + 1}`,
      deckId,
      front: front || '(Recto vide)',
      back: back || '(Verso vide)',
      tags,
      reps: 0,
      intervalDays: 0,
      ease: 2.5,
      lapses: 0,
      dueAt: 0,
    });
  }

  return {
    deck: {
      id: deckId,
      name: deckName.replace(/\.(txt|tsv|csv)$/i, '') || 'Paquet importé',
      source: 'import',
    },
    cards,
  };
}

async function invokeAnkiConnect<T>(
  url: string,
  action: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, version: 6, params }),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} depuis AnkiConnect`);
  }

  const payload = (await response.json()) as AnkiConnectResponse<T>;
  if (payload.error) {
    throw new Error(payload.error);
  }
  return payload.result;
}

export async function fetchDecks(url: string = DEFAULT_ANKICONNECT_URL): Promise<string[]> {
  return invokeAnkiConnect<string[]>(url, 'deckNames');
}

export async function fetchDueCards(
  deckName: string,
  url: string = DEFAULT_ANKICONNECT_URL,
  limit: number = 30,
): Promise<{ deck: Deck; cards: Card[] }> {
  const escaped = deckName.replace(/"/g, '\\"');
  const cardIds = await invokeAnkiConnect<number[]>(url, 'findCards', {
    query: `deck:"${escaped}" (is:due OR is:new)`,
  });

  const sliced = cardIds.slice(0, limit);
  const deckId = `ac-${deckName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

  if (sliced.length === 0) {
    return {
      deck: { id: deckId, name: deckName, source: 'ankiconnect' },
      cards: [],
    };
  }

  const infos = await invokeAnkiConnect<AnkiCardInfo[]>(url, 'cardsInfo', {
    cards: sliced,
  });

  const cards: Card[] = infos.map((info) => ({
    id: `ac-${info.cardId}`,
    deckId,
    front: cleanAnkiHtml(info.question) || '(Question)',
    back: cleanAnkiHtml(info.answer) || '(Réponse)',
    reps: info.reps ?? 0,
    intervalDays: info.interval ?? 0,
    ease: info.factor ? Math.max(1.3, info.factor / 1000) : 2.5,
    lapses: info.lapses ?? 0,
    dueAt: 0,
    ankiCardId: info.cardId,
  }));

  return {
    deck: { id: deckId, name: deckName, source: 'ankiconnect' },
    cards,
  };
}

export async function answerCard(
  ankiCardId: number,
  rating: Rating,
  url: string = DEFAULT_ANKICONNECT_URL,
): Promise<boolean> {
  const results = await invokeAnkiConnect<boolean[]>(url, 'answerCards', {
    answers: [{ cardId: ankiCardId, ease: RATING_TO_EASE[rating] }],
  });
  return Boolean(results?.[0]);
}
