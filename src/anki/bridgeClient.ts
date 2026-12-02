import type { Card, Deck, Rating } from '../types';

const ANDROID_BRIDGE_BASE = 'http://127.0.0.1:8765';

export interface LocalAnkiDeckSummary {
  id: string;
  name: string;
  totalCards: number;
  dueCards: number;
}

export interface BridgeDecksResponse {
  profile: string;
  decks: LocalAnkiDeckSummary[];
}

export interface BridgeCardsResponse {
  deck: Deck;
  cards: Card[];
}

let activeBridgeBase: string | null = null;

function isAndroidBridge(): boolean {
  return activeBridgeBase === ANDROID_BRIDGE_BASE;
}

export function getActiveBridgeLabel(): string {
  if (activeBridgeBase === ANDROID_BRIDGE_BASE) {
    return 'AnkiDroid hors-ligne (127.0.0.1:8765)';
  }
  if (activeBridgeBase === '') {
    return 'Anki Mac (serveur local)';
  }
  return 'Aucun pont détecté';
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function syncDecks(): Promise<BridgeDecksResponse> {
  const candidates = [ANDROID_BRIDGE_BASE, ''];
  let lastError: unknown = null;

  for (const base of candidates) {
    try {
      const timeout = base === ANDROID_BRIDGE_BASE ? 850 : 4000;
      const res = await fetchWithTimeout(`${base}/api/local-anki/decks`, { method: 'GET' }, timeout);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as BridgeDecksResponse;
      if (Array.isArray(data.decks)) {
        activeBridgeBase = base;
        return data;
      }
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Pont Anki inaccessible');
}

export async function fetchDeckCards(deckId: string, limit: number = 40): Promise<BridgeCardsResponse> {
  if (activeBridgeBase === null) {
    await syncDecks();
  }
  const base = activeBridgeBase ?? '';
  const res = await fetch(
    `${base}/api/local-anki/cards?deckId=${encodeURIComponent(deckId)}&limit=${limit}`,
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as BridgeCardsResponse;
}

const RATING_TO_EASE: Record<Rating, 1 | 2 | 3 | 4> = {
  again: 1,
  hard: 2,
  good: 3,
  easy: 4,
};

export async function pushAnswer(
  noteId: number | undefined,
  cardOrd: number | undefined,
  rating: Rating,
): Promise<void> {
  if (!isAndroidBridge() || noteId === undefined || cardOrd === undefined) return;
  try {
    await fetch(`${ANDROID_BRIDGE_BASE}/api/local-anki/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId,
        cardOrd,
        ease: RATING_TO_EASE[rating],
        timeTakenMs: 5000,
      }),
    });
  } catch {
    // Keep local review flow uninterrupted if background sync fails
  }
}

export async function pushSuspend(
  noteId: number | undefined,
  cardOrd: number | undefined,
): Promise<void> {
  if (!isAndroidBridge() || noteId === undefined || cardOrd === undefined) return;
  try {
    await fetch(`${ANDROID_BRIDGE_BASE}/api/local-anki/suspend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId, cardOrd }),
    });
  } catch {
    // Keep local review flow uninterrupted
  }
}

export function sendDebugLog(message: string): void {
  try {
    if (window.location.protocol.startsWith('http')) {
      void fetch('/api/debug-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Ignore telemetry failures
  }
}
