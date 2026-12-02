import type { Card, ControllerAction, Deck, Rating } from '../types';

const ANDROID_BRIDGE_BASE = 'http://127.0.0.1:8765';

export interface LocalAnkiDeckSummary {
  id: string;
  name: string;
  totalCards: number;
  dueCards: number;
  newCards?: number;
  learnCards?: number;
  reviewCards?: number;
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
  return (
    activeBridgeBase === ANDROID_BRIDGE_BASE ||
    (typeof window !== 'undefined' && window.location.origin === ANDROID_BRIDGE_BASE)
  );
}

export function getActiveBridgeLabel(): string {
  if (isAndroidBridge()) {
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
      const timeout = base === ANDROID_BRIDGE_BASE ? 2500 : 4000;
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

export interface LiveDeckCounts {
  newCards: number;
  learnCards: number;
  reviewCards: number;
  dueCards: number;
}

export interface BridgeMutationResult {
  ok: boolean;
  error?: string;
  counts?: LiveDeckCounts;
}

async function postBridgeMutation(
  endpoint: '/api/local-anki/answer' | '/api/local-anki/suspend' | '/api/local-anki/sync',
  body: Record<string, unknown>,
): Promise<BridgeMutationResult> {
  if (!isAndroidBridge() && activeBridgeBase !== null) {
    return { ok: false };
  }
  try {
    const res = await fetch(`${ANDROID_BRIDGE_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: { ok?: boolean; error?: string; counts?: LiveDeckCounts } = {};
    try {
      parsed = JSON.parse(text) as { ok?: boolean; error?: string; counts?: LiveDeckCounts };
    } catch {
      // Ignore invalid JSON
    }
    if (!res.ok) {
      return { ok: false, error: parsed.error || `HTTP ${res.status}` };
    }
    if (!parsed.ok) {
      return { ok: false, error: parsed.error || 'Carte non trouvée dans AnkiDroid' };
    }
    activeBridgeBase = ANDROID_BRIDGE_BASE;
    return { ok: true, counts: parsed.counts };
  } catch (err) {
    if (isAndroidBridge()) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    return { ok: false };
  }
}

export async function pushAnswer(
  noteId: number | undefined,
  cardOrd: number | undefined,
  rating: Rating,
  timeTakenMs: number = 5000,
  deckId?: string,
): Promise<BridgeMutationResult> {
  if (noteId === undefined || cardOrd === undefined) {
    return { ok: false, error: 'Identifiant Anki manquant' };
  }
  return postBridgeMutation('/api/local-anki/answer', {
    noteId,
    cardOrd,
    ease: RATING_TO_EASE[rating],
    timeTakenMs,
    ...(deckId ? { deckId } : {}),
  });
}

export async function pushSuspend(
  noteId: number | undefined,
  cardOrd: number | undefined,
  deckId?: string,
): Promise<BridgeMutationResult> {
  if (noteId === undefined || cardOrd === undefined) {
    return { ok: false, error: 'Identifiant Anki manquant' };
  }
  return postBridgeMutation('/api/local-anki/suspend', {
    noteId,
    cardOrd,
    ...(deckId ? { deckId } : {}),
  });
}

export async function triggerAnkiWebSync(): Promise<BridgeMutationResult> {
  return postBridgeMutation('/api/local-anki/sync', {});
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

export function startNativeControllerLoop(
  onEvent: (action: ControllerAction, detail: string) => void,
  onStatus?: (enabled: boolean) => void,
): () => void {
  let stopped = false;
  let activeAbort: AbortController | null = null;
  let since = -1;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });

  const loop = async () => {
    while (!stopped) {
      activeAbort = new AbortController();
      const timeoutId = window.setTimeout(() => activeAbort?.abort(), 14_000);
      try {
        const waitMs = since < 0 ? 0 : 10_000;
        const res = await fetch(
          `${ANDROID_BRIDGE_BASE}/api/local-anki/input?since=${since}&wait=${waitMs}`,
          { method: 'GET', signal: activeAbort.signal },
        );
        window.clearTimeout(timeoutId);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          seq?: number;
          accessibilityEnabled?: boolean;
          events?: Array<{ seq?: number; action?: ControllerAction; detail?: string }>;
        };
        if (typeof data.accessibilityEnabled === 'boolean') {
          onStatus?.(data.accessibilityEnabled);
        }
        if (typeof data.seq === 'number') {
          since = data.seq;
        }
        if (Array.isArray(data.events)) {
          for (const ev of data.events) {
            if (ev.action) {
              onEvent(ev.action, ev.detail ?? 'Manette');
            }
          }
        }
      } catch {
        window.clearTimeout(timeoutId);
        if (stopped) break;
        await sleep(4000);
      }
    }
  };

  void loop();

  return () => {
    stopped = true;
    activeAbort?.abort();
  };
}
