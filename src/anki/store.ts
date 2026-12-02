import { needsBitmapRender } from '../g2/glyphRenderer';
import type { Card, Deck, G2ViewPayload, Rating, ReviewSnapshot, Screen } from '../types';
import { DEMO_CARDS, DEMO_DECKS } from './demoDecks';
import { formatNextInterval, reviewCard } from './sm2';

const STORAGE_KEY = 'even-g2-anki:store:v2';

interface PersistedState {
  decks: Deck[];
  cards: Card[];
  selectedDeckIndex: number;
  reviewedToday: number;
  lastReviewDate: string;
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function cloneDemoState(): PersistedState {
  return {
    decks: DEMO_DECKS.map((d) => ({ ...d })),
    cards: DEMO_CARDS.map((c) => ({ ...c })),
    selectedDeckIndex: 0,
    reviewedToday: 0,
    lastReviewDate: todayKey(),
  };
}

export interface DeckTreeNode {
  segment: string;
  fullPath: string[];
  deck: Deck | null;
  hasChildren: boolean;
}

function splitDeckSegments(name: string): string[] {
  const parts = name
    .split(/\s*::\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [name.trim() || 'Anki'];
}

const G2_LINE_WIDTH = 38;
const G2_VISIBLE_LINES = 6;
const G2_SCROLL_STEP = 3;

function truncateText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function wrapLines(text: string, maxCols: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trimEnd();
    if (!trimmed.trim()) {
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      continue;
    }
    let current = '';
    for (const word of trimmed.trim().split(/\s+/)) {
      if (word.length > maxCols) {
        if (current) {
          out.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += maxCols) {
          const chunk = word.slice(i, i + maxCols);
          if (chunk.length === maxCols) {
            out.push(chunk);
          } else {
            current = chunk;
          }
        }
        continue;
      }
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxCols) {
        current = `${current} ${word}`;
      } else {
        out.push(current);
        current = word;
      }
    }
    if (current) {
      out.push(current);
    }
  }
  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }
  return out.length > 0 ? out : [''];
}

export class AnkiStore {
  private decks: Deck[] = [];
  private cards: Card[] = [];
  private selectedDeckIndex = 0;
  private screen: Screen = 'decks';
  private activeQueueIds: string[] = [];
  private activeCardIndex = 0;
  private cardScrollLine = 0;
  private browsePath: string[] = [];
  private browseCursor = 0;
  private browseCursorHistory: number[] = [];
  private activeDeckId: string | null = null;
  private transientBanner: string | null = null;
  private displaySleeping = false;
  private reviewedToday = 0;
  private lastReviewDate = todayKey();
  private undoStack: ReviewSnapshot[] = [];
  private listeners = new Set<() => void>();

  constructor() {
    this.load();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    this.save();
    for (const listener of this.listeners) {
      listener();
    }
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        Object.assign(this, cloneDemoState());
        return;
      }
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (!Array.isArray(parsed.decks) || !Array.isArray(parsed.cards) || parsed.decks.length === 0) {
        Object.assign(this, cloneDemoState());
        return;
      }
      this.decks = parsed.decks;
      this.cards = parsed.cards;
      this.selectedDeckIndex = Math.min(
        Math.max(0, parsed.selectedDeckIndex ?? 0),
        this.decks.length - 1,
      );
      const today = todayKey();
      this.lastReviewDate = parsed.lastReviewDate ?? today;
      this.reviewedToday = this.lastReviewDate === today ? (parsed.reviewedToday ?? 0) : 0;
      this.lastReviewDate = today;
    } catch {
      Object.assign(this, cloneDemoState());
    }
  }

  private save(): void {
    try {
      const data: PersistedState = {
        decks: this.decks,
        cards: this.cards,
        selectedDeckIndex: this.selectedDeckIndex,
        reviewedToday: this.reviewedToday,
        lastReviewDate: this.lastReviewDate,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Ignore quota errors
    }
  }

  isDisplaySleeping(): boolean {
    return this.displaySleeping;
  }

  toggleDisplaySleep(): boolean {
    this.displaySleeping = !this.displaySleeping;
    this.emit();
    return this.displaySleeping;
  }

  setTransientBanner(text: string | null): void {
    if (this.transientBanner === text) return;
    this.transientBanner = text;
    this.emit();
  }

  getScreen(): Screen {
    return this.screen;
  }

  getDecks(): Deck[] {
    return this.decks;
  }

  getSelectedDeckIndex(): number {
    return this.selectedDeckIndex;
  }

  getSelectedDeck(): Deck | undefined {
    if (this.screen !== 'decks' && this.activeDeckId) {
      const active = this.decks.find((d) => d.id === this.activeDeckId);
      if (active) return active;
    }
    const selectedNode = this.getSelectedTreeNode();
    if (selectedNode?.deck) return selectedNode.deck;
    if (selectedNode) {
      return this.getDescendantDecks(selectedNode.fullPath)[0];
    }
    return this.decks[this.selectedDeckIndex];
  }

  getBrowsePath(): string[] {
    return [...this.browsePath];
  }

  getDescendantDecks(path: string[]): Deck[] {
    return this.decks.filter((d) => {
      const segs = splitDeckSegments(d.name);
      if (segs.length < path.length) return false;
      return path.every((p, idx) => segs[idx] === p);
    });
  }

  getVisibleTreeNodes(): DeckTreeNode[] {
    const depth = this.browsePath.length;
    const bySegment = new Map<string, DeckTreeNode>();

    for (const d of this.decks) {
      const segs = splitDeckSegments(d.name);
      if (segs.length <= depth) continue;
      if (!this.browsePath.every((p, idx) => segs[idx] === p)) continue;

      const segment = segs[depth];
      const existing = bySegment.get(segment);
      if (!existing) {
        bySegment.set(segment, {
          segment,
          fullPath: [...this.browsePath, segment],
          deck: segs.length === depth + 1 ? d : null,
          hasChildren: segs.length > depth + 1,
        });
      } else {
        if (segs.length === depth + 1 && !existing.deck) {
          existing.deck = d;
        }
        if (segs.length > depth + 1) {
          existing.hasChildren = true;
        }
      }
    }

    return Array.from(bySegment.values()).sort((a, b) =>
      a.segment.localeCompare(b.segment, 'fr', { sensitivity: 'base' }),
    );
  }

  getSelectedTreeNode(): DeckTreeNode | undefined {
    const nodes = this.getVisibleTreeNodes();
    if (nodes.length === 0) return undefined;
    const idx = Math.min(Math.max(0, this.browseCursor), nodes.length - 1);
    return nodes[idx];
  }

  enterSelectedFolder(): boolean {
    const node = this.getSelectedTreeNode();
    if (!node || !node.hasChildren) return false;
    this.browseCursorHistory.push(this.browseCursor);
    this.browsePath = [...node.fullPath];
    this.browseCursor = 0;
    this.emit();
    return true;
  }

  goToParentFolder(): boolean {
    if (this.browsePath.length === 0) return false;
    this.browsePath = this.browsePath.slice(0, -1);
    const nodes = this.getVisibleTreeNodes();
    const prev = this.browseCursorHistory.pop() ?? 0;
    this.browseCursor = nodes.length > 0 ? Math.min(Math.max(0, prev), nodes.length - 1) : 0;
    this.emit();
    return true;
  }

  getDueCardsForDeck(deckId: string, now: number = Date.now()): Card[] {
    return this.cards.filter((c) => c.deckId === deckId && !c.suspended && c.dueAt <= now);
  }

  getTotalCardsForDeck(deckId: string): number {
    return this.cards.filter((c) => c.deckId === deckId && !c.suspended).length;
  }

  hasLoadedCardsForDeck(deckId: string): boolean {
    return this.cards.some((c) => c.deckId === deckId);
  }

  getDeckCounts(
    deck: Deck,
    now: number = Date.now(),
  ): { due: number; total: number; newCards?: number; learnCards?: number; reviewCards?: number } {
    if (deck.source === 'local-anki' && deck.remoteDueCount !== undefined) {
      return {
        due: deck.remoteDueCount,
        total: deck.remoteTotalCount ?? deck.remoteDueCount,
        newCards: deck.remoteNewCount,
        learnCards: deck.remoteLearnCount,
        reviewCards: deck.remoteReviewCount,
      };
    }
    const totalLoaded = this.getTotalCardsForDeck(deck.id);
    if (totalLoaded > 0) {
      return {
        due: this.getDueCardsForDeck(deck.id, now).length,
        total: totalLoaded,
      };
    }
    return {
      due: deck.remoteDueCount ?? 0,
      total: deck.remoteTotalCount ?? 0,
      newCards: deck.remoteNewCount,
      learnCards: deck.remoteLearnCount,
      reviewCards: deck.remoteReviewCount,
    };
  }

  getCurrentCard(): Card | undefined {
    const id = this.activeQueueIds[this.activeCardIndex];
    if (!id) return undefined;
    return this.cards.find((c) => c.id === id);
  }

  getUpcomingCards(count: number = 5): Card[] {
    if (this.screen !== 'question' && this.screen !== 'answer') return [];
    const byId = new Map(this.cards.map((c) => [c.id, c]));
    const out: Card[] = [];
    const end = Math.min(this.activeQueueIds.length, this.activeCardIndex + count);
    for (let i = this.activeCardIndex; i < end; i += 1) {
      const card = byId.get(this.activeQueueIds[i]);
      if (card) out.push(card);
    }
    return out;
  }

  getSessionProgress(): { current: number; total: number; remaining: number; reviewedToday: number } {
    const total = this.activeQueueIds.length;
    const remaining = Math.max(0, total - this.activeCardIndex);
    const current = total > 0 ? Math.min(this.activeCardIndex + 1, total) : 0;
    return {
      current,
      total,
      remaining,
      reviewedToday: this.reviewedToday,
    };
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  moveDeckCursor(delta: number): void {
    const nodes = this.getVisibleTreeNodes();
    if (nodes.length === 0) return;
    const current = Math.min(Math.max(0, this.browseCursor), nodes.length - 1);
    const next = (current + delta + nodes.length) % nodes.length;
    this.browseCursor = next;
    const node = nodes[next];
    if (node?.deck) {
      const idx = this.decks.findIndex((d) => d.id === node.deck!.id);
      if (idx >= 0) this.selectedDeckIndex = idx;
    }
    this.emit();
  }

  selectDeck(index: number): void {
    if (index < 0 || index >= this.decks.length) return;
    this.selectedDeckIndex = index;
    const target = this.decks[index];
    if (target) {
      this.startDeckById(target.id);
    }
  }

  startDeckById(deckId: string): void {
    const deck = this.decks.find((d) => d.id === deckId);
    if (!deck) return;
    this.activeDeckId = deck.id;
    const due = this.getDueCardsForDeck(deck.id);
    this.activeQueueIds = due.map((c) => c.id);
    this.activeCardIndex = 0;
    this.cardScrollLine = 0;
    this.screen = this.activeQueueIds.length > 0 ? 'question' : 'done';
    this.emit();
  }

  startSelectedDeck(): void {
    const deck = this.getSelectedDeck();
    if (!deck) return;
    this.startDeckById(deck.id);
  }

  flipCard(): void {
    if (this.screen === 'question') {
      this.cardScrollLine = 0;
      this.screen = 'answer';
      this.emit();
    }
  }

  private getCurrentCardLines(): string[] {
    const card = this.getCurrentCard();
    if (!card) return [];
    if (this.screen === 'question') {
      return wrapLines(truncateText(card.front, 2000), G2_LINE_WIDTH);
    }
    if (this.screen === 'answer') {
      const qPreview = truncateText(card.front.replace(/\n+/g, ' / '), 70);
      const aBody = truncateText(card.back, 2000);
      return wrapLines(`${qPreview}\n────────────────────\n${aBody}`, G2_LINE_WIDTH);
    }
    return [];
  }

  scrollCard(deltaSteps: number): void {
    if (this.screen !== 'question' && this.screen !== 'answer') return;
    const maxOffset = Math.max(0, this.getCurrentCardLines().length - G2_VISIBLE_LINES);
    if (maxOffset <= 0) return;
    const next = Math.max(0, Math.min(maxOffset, this.cardScrollLine + deltaSteps * G2_SCROLL_STEP));
    if (next !== this.cardScrollLine) {
      this.cardScrollLine = next;
      this.emit();
    }
  }

  /**
   * Rate the active card using SM-2. If rated 'again', it stays in the current session queue
   * at the end (Anki-style relearning) so the user sees it again before finishing.
   */
  rateCard(rating: Rating): { updatedCard: Card } | null {
    if (this.screen !== 'answer') return null;
    const current = this.getCurrentCard();
    if (!current) return null;

    const now = Date.now();
    this.undoStack.push({
      kind: 'rate',
      card: { ...current },
      previousIndex: this.activeCardIndex,
      previousScreen: this.screen,
      reviewedTodayDelta: 1,
    });

    const updated = reviewCard(current, rating, now);
    this.cards = this.cards.map((c) => (c.id === updated.id ? updated : c));

    const today = todayKey();
    if (this.lastReviewDate !== today) {
      this.reviewedToday = 0;
      this.lastReviewDate = today;
    }
    this.reviewedToday += 1;

    if (rating === 'again') {
      // Re-append to the end of the session queue if there are other cards or repeat
      this.activeQueueIds.push(updated.id);
    } else {
      this.decks = this.decks.map((d) =>
        d.id === current.deckId && d.source === 'local-anki' && d.remoteDueCount !== undefined
          ? { ...d, remoteDueCount: Math.max(0, d.remoteDueCount - 1) }
          : d,
      );
    }

    this.activeCardIndex += 1;
    this.cardScrollLine = 0;
    if (this.activeCardIndex >= this.activeQueueIds.length) {
      this.screen = 'done';
    } else {
      this.screen = 'question';
    }

    this.emit();
    return { updatedCard: updated };
  }

  suspendCurrentCard(): Card | null {
    if (this.screen !== 'question' && this.screen !== 'answer') return null;
    const current = this.getCurrentCard();
    if (!current) return null;

    this.undoStack.push({
      kind: 'suspend',
      card: { ...current },
      previousIndex: this.activeCardIndex,
      previousScreen: this.screen,
      reviewedTodayDelta: 0,
    });

    const updated: Card = { ...current, suspended: true };
    this.cards = this.cards.map((c) => (c.id === updated.id ? updated : c));
    this.decks = this.decks.map((d) =>
      d.id === current.deckId && d.source === 'local-anki' && d.remoteDueCount !== undefined
        ? { ...d, remoteDueCount: Math.max(0, d.remoteDueCount - 1) }
        : d,
    );

    this.activeCardIndex += 1;
    this.cardScrollLine = 0;
    if (this.activeCardIndex >= this.activeQueueIds.length) {
      this.screen = 'done';
    } else {
      this.screen = 'question';
    }

    this.emit();
    return updated;
  }

  undoLastReview(): boolean {
    const snapshot = this.undoStack.pop();
    if (!snapshot) return false;

    this.cards = this.cards.map((c) => (c.id === snapshot.card.id ? snapshot.card : c));
    this.reviewedToday = Math.max(0, this.reviewedToday - snapshot.reviewedTodayDelta);

    // If 'again' appended an extra copy at the end, trim it
    if (
      snapshot.kind === 'rate' &&
      this.activeQueueIds.length > snapshot.previousIndex + 1 &&
      this.activeQueueIds[this.activeQueueIds.length - 1] === snapshot.card.id
    ) {
      this.activeQueueIds.pop();
    }

    this.activeCardIndex = snapshot.previousIndex;
    this.cardScrollLine = 0;
    this.screen = 'question';
    this.emit();
    return true;
  }

  goToDecks(): void {
    this.cardScrollLine = 0;
    this.screen = 'decks';
    this.emit();
  }

  resetDeckProgress(deckId?: string): void {
    const targetId = deckId ?? this.getSelectedDeck()?.id;
    if (!targetId) return;
    this.cards = this.cards.map((c) =>
      c.deckId === targetId
        ? { ...c, reps: 0, intervalDays: 0, ease: 2.5, lapses: 0, dueAt: 0 }
        : c,
    );
    this.undoStack = [];
    if (this.screen === 'done' || this.screen === 'question' || this.screen === 'answer') {
      this.startSelectedDeck();
    } else {
      this.emit();
    }
  }

  setLocalAnkiCatalog(
    summaries: Array<{
      id: string;
      name: string;
      dueCards: number;
      totalCards: number;
      newCards?: number;
      learnCards?: number;
      reviewCards?: number;
    }>,
  ): void {
    if (summaries.length === 0) return;

    const prevSelected = this.getSelectedDeck();
    const demoDeckIds = new Set(this.decks.filter((d) => d.source === 'demo').map((d) => d.id));
    if (demoDeckIds.size > 0) {
      this.decks = this.decks.filter((d) => d.source !== 'demo');
      this.cards = this.cards.filter((c) => !demoDeckIds.has(c.deckId));
    }

    const existingById = new Map(this.decks.map((d) => [d.id, d]));
    const localDecks: Deck[] = summaries.map((s) => {
      const id = `local-${s.id}`;
      const prev = existingById.get(id);
      return {
        ...(prev ?? {}),
        id,
        name: s.name,
        source: 'local-anki',
        remoteDeckId: s.id,
        remoteNewCount: s.newCards ?? prev?.remoteNewCount,
        remoteLearnCount: s.learnCards ?? prev?.remoteLearnCount,
        remoteReviewCount: s.reviewCards ?? prev?.remoteReviewCount,
        remoteDueCount: s.dueCards,
        remoteTotalCount: s.totalCards,
      };
    });

    const nonLocalDecks = this.decks.filter((d) => d.source !== 'local-anki');
    this.decks = [...localDecks, ...nonLocalDecks];

    if (!prevSelected || prevSelected.source === 'demo') {
      this.selectedDeckIndex = 0;
    } else {
      const idx = this.decks.findIndex((d) => d.id === prevSelected.id);
      this.selectedDeckIndex = idx >= 0 ? idx : 0;
    }

    let nodes = this.getVisibleTreeNodes();
    if (this.browsePath.length > 0 && nodes.length === 0) {
      this.browsePath = [];
      this.browseCursorHistory = [];
      nodes = this.getVisibleTreeNodes();
    }
    this.browseCursor =
      nodes.length > 0 ? Math.min(Math.max(0, this.browseCursor), nodes.length - 1) : 0;

    this.emit();
  }

  updateDeckCounts(
    deckId: string,
    counts: { newCards?: number; learnCards?: number; reviewCards?: number; dueCards: number },
  ): void {
    let changed = false;
    this.decks = this.decks.map((d) => {
      if (d.id !== deckId) return d;
      changed = true;
      return {
        ...d,
        remoteNewCount: counts.newCards ?? d.remoteNewCount,
        remoteLearnCount: counts.learnCards ?? d.remoteLearnCount,
        remoteReviewCount: counts.reviewCards ?? d.remoteReviewCount,
        remoteDueCount: counts.dueCards,
        remoteTotalCount: Math.max(d.remoteTotalCount ?? 0, counts.dueCards),
      };
    });
    if (changed) {
      this.emit();
    }
  }

  appendCardsToActiveDeck(deckId: string, incoming: Card[]): void {
    const selected = this.getSelectedDeck();
    if (!selected || selected.id !== deckId || incoming.length === 0) return;

    const pendingIds = new Set(this.activeQueueIds.slice(this.activeCardIndex));
    const toAppend = incoming.filter((c) => !pendingIds.has(c.id));
    if (toAppend.length === 0) return;

    const incomingById = new Map(toAppend.map((c) => [c.id, c]));
    this.cards = [...this.cards.filter((c) => !incomingById.has(c.id)), ...toAppend];
    for (const c of toAppend) {
      this.activeQueueIds.push(c.id);
    }

    if (this.screen === 'done' && this.activeCardIndex < this.activeQueueIds.length) {
      this.screen = 'question';
    }
    this.emit();
  }

  importDeck(deck: Deck, newCards: Card[]): void {
    // Replace existing deck with same id if re-syncing from AnkiConnect or local Anki
    const existingIdx = this.decks.findIndex((d) => d.id === deck.id);
    if (existingIdx >= 0) {
      const prev = this.decks[existingIdx];
      this.decks[existingIdx] = {
        ...prev,
        ...deck,
        remoteDeckId: deck.remoteDeckId ?? prev.remoteDeckId,
        remoteNewCount: deck.remoteNewCount ?? prev.remoteNewCount,
        remoteLearnCount: deck.remoteLearnCount ?? prev.remoteLearnCount,
        remoteReviewCount: deck.remoteReviewCount ?? prev.remoteReviewCount,
        remoteDueCount: deck.remoteDueCount ?? prev.remoteDueCount,
        remoteTotalCount: deck.remoteTotalCount ?? prev.remoteTotalCount,
      };
      this.cards = [...this.cards.filter((c) => c.deckId !== deck.id), ...newCards];
    } else {
      this.decks = [...this.decks, deck];
      this.cards = [...this.cards, ...newCards];
    }
    this.undoStack = [];
    this.startDeckById(deck.id);
  }

  resetAllDemo(): void {
    Object.assign(this, cloneDemoState());
    this.screen = 'decks';
    this.activeQueueIds = [];
    this.activeCardIndex = 0;
    this.undoStack = [];
    this.emit();
  }

  clearLoadedCardsForLocalDecks(): void {
    this.cards = this.cards.filter((c) => !c.deckId.startsWith('local-'));
    this.activeQueueIds = [];
    this.activeCardIndex = 0;
    this.cardScrollLine = 0;
    this.undoStack = [];
    if (this.screen !== 'decks') {
      this.screen = 'decks';
    }
    this.emit();
  }

  private formatRemainingLabel(deck: Deck, now: number, compact: boolean): string {
    if (
      deck.remoteNewCount !== undefined &&
      deck.remoteLearnCount !== undefined &&
      deck.remoteReviewCount !== undefined
    ) {
      return `${deck.remoteNewCount}/${deck.remoteLearnCount}/${deck.remoteReviewCount}`;
    }
    if (deck.source === 'local-anki' && deck.remoteDueCount !== undefined) {
      return compact ? `reste ${deck.remoteDueCount}` : `(${deck.remoteDueCount})`;
    }
    const counts = this.getDeckCounts(deck, now);
    return compact ? `reste ${counts.due}` : `(${counts.due}/${counts.total})`;
  }

  private formatTreeNodeCount(node: DeckTreeNode, now: number): string {
    if (node.deck) {
      return this.formatRemainingLabel(node.deck, now, false);
    }
    const descendants = this.getDescendantDecks(node.fullPath);
    if (descendants.length === 0) return '(0)';
    const allHaveBreakdown = descendants.every(
      (d) =>
        d.remoteNewCount !== undefined &&
        d.remoteLearnCount !== undefined &&
        d.remoteReviewCount !== undefined,
    );
    if (allHaveBreakdown) {
      let n = 0;
      let l = 0;
      let r = 0;
      for (const d of descendants) {
        n += d.remoteNewCount ?? 0;
        l += d.remoteLearnCount ?? 0;
        r += d.remoteReviewCount ?? 0;
      }
      return `${n}/${l}/${r}`;
    }
    const totalDue = descendants.reduce((sum, d) => sum + this.getDeckCounts(d, now).due, 0);
    return `(${totalDue})`;
  }

  /**
   * Build the structured 3-container payload for the 576x288 Even G2 HUD.
   */
  getG2ViewPayload(): G2ViewPayload {
    const deck = this.getSelectedDeck();
    const now = Date.now();

    if (this.displaySleeping) {
      return { screen: this.screen, header: '', body: '', footer: '', blank: true };
    }

    if (this.screen === 'decks') {
      const nodes = this.getVisibleTreeNodes();
      const cursor =
        nodes.length > 0 ? Math.min(Math.max(0, this.browseCursor), nodes.length - 1) : 0;
      const visibleWindow = 5;
      const start = Math.max(
        0,
        Math.min(
          cursor - Math.floor(visibleWindow / 2),
          Math.max(0, nodes.length - visibleWindow),
        ),
      );
      const slice = nodes.slice(start, start + visibleWindow);
      const lines = slice.map((node, idx) => {
        const realIdx = start + idx;
        const prefix = realIdx === cursor ? '>' : ' ';
        const label = node.hasChildren ? `${node.segment}/` : node.segment;
        return `${prefix} ${truncateText(label, 22)}  ${this.formatTreeNodeCount(node, now)}`;
      });

      const selectedNode = nodes[cursor];
      const inSubfolder = this.browsePath.length > 0;
      const defaultHeader = inSubfolder
        ? `${truncateText(this.browsePath.join(' / '), 24)}  •  Nouv/Cours/Rév`
        : `ANKI  •  ${this.reviewedToday} faites  •  Nouv/Cours/Rév`;
      const header = this.transientBanner ?? defaultHeader;

      let footer = '[A] Réviser  [↑/↓] Choisir  [+] Synchro';
      if (selectedNode?.hasChildren) {
        footer = inSubfolder
          ? '[A] Ouvrir  [X] Tout réviser  [B/−] Retour'
          : '[A] Ouvrir  [X] Tout réviser  [+] Synchro';
      } else if (inSubfolder) {
        footer = '[A] Réviser  [B/−] Retour  [+] Synchro';
      }

      return {
        screen: 'decks',
        header,
        body: lines.join('\n') || 'Aucun paquet disponible',
        footer,
      };
    }

    const card = this.getCurrentCard();
    const { remaining } = this.getSessionProgress();
    const shortDeckName = deck ? splitDeckSegments(deck.name).pop() ?? deck.name : 'Anki';
    const deckTitle = truncateText(shortDeckName, 18);
    const remainingText = deck ? this.formatRemainingLabel(deck, now, true) : `${remaining} rest.`;

    if (this.screen === 'done' || !card) {
      return {
        screen: 'done',
        header: `${deckTitle}  •  Terminé`,
        body: `Session terminée !\n\nCartes révisées aujourd'hui : ${this.reviewedToday}\nAppuyez sur [A] pour revenir aux paquets.`,
        footer: '[A / −] Paquets   [L] Carte préc.',
      };
    }

    const allLines = this.getCurrentCardLines();
    const maxOffset = Math.max(0, allLines.length - G2_VISIBLE_LINES);
    const offset = Math.min(this.cardScrollLine, maxOffset);
    const visibleBody = allLines.slice(offset, offset + G2_VISIBLE_LINES).join('\n');
    const scrollHint =
      maxOffset > 0
        ? offset > 0 && offset < maxOffset
          ? ' ▲▼'
          : offset === 0
            ? ' ▼'
            : ' ▲'
        : '';

    const imageUrl =
      this.screen === 'question'
        ? card.frontImages?.[0]
        : (card.backImages?.[0] ?? card.frontImages?.[0]);

    if (imageUrl) {
      const isQuestion = this.screen === 'question';
      const audioIcon = (isQuestion ? card.frontAudio?.length : card.backAudio?.length || card.frontAudio?.length)
        ? ' 🔊'
        : '';
      const isFlag = /flag/i.test(imageUrl);
      const flagLegend = isFlag && isQuestion ? '\n\n■ Rouge  /// Vert\n═ Bleu   ░ Jaune' : '';
      const caption = isQuestion
        ? `${truncateText(card.front, 140)}${flagLegend}`
        : [truncateText(card.front.replace(/\n+/g, ' / '), 50), '──────', truncateText(card.back, 220)]
            .filter((part) => part.trim().length > 0)
            .join('\n');
      return {
        screen: this.screen,
        header: `${deckTitle}  •  ${remainingText}  •  ${isQuestion ? 'Recto' : 'Verso'}${audioIcon}`,
        body: caption,
        footer: isQuestion
          ? '[A] Réponse  [L] Préc.  [−] Paquets'
          : `[B] ${formatNextInterval(card, 'again', now)}  [Y] ${formatNextInterval(card, 'hard', now)}  [A] ${formatNextInterval(card, 'good', now)}  [X] ${formatNextInterval(card, 'easy', now)}`,
        imageUrl,
        imageOcclusion: card.imageOcclusion
          ? { ...card.imageOcclusion, reveal: !isQuestion }
          : undefined,
        imageCaption: caption,
      };
    }

    if (this.screen === 'question') {
      const audioIcon = card.frontAudio?.length ? ' 🔊' : '';
      const useBitmap = needsBitmapRender(card.front, card.frontItalic);
      return {
        screen: 'question',
        header: `${deckTitle}  •  ${remainingText}  •  Recto${scrollHint}${audioIcon}`,
        body: visibleBody,
        footer:
          maxOffset > 0
            ? '[↑/↓] Défiler  [A] Réponse  [L] Préc.'
            : '[A] Réponse  [L] Préc.  [−] Paquets',
        useBitmap,
        bitmapText: useBitmap ? truncateText(card.front, 120) : undefined,
        bitmapItalic: Boolean(card.frontItalic),
      };
    }

    // Answer screen
    const tAgain = formatNextInterval(card, 'again', now);
    const tHard = formatNextInterval(card, 'hard', now);
    const tGood = formatNextInterval(card, 'good', now);
    const tEasy = formatNextInterval(card, 'easy', now);
    const audioIcon = card.backAudio?.length || card.frontAudio?.length ? ' 🔊' : '';
    const useBitmap = needsBitmapRender(card.back, card.backItalic);
    const combinedBitmap =
      card.front.length <= 24 && card.back.length <= 40
        ? `${card.front}\n${card.back}`
        : truncateText(card.back, 120);

    return {
      screen: 'answer',
      header: `${deckTitle}  •  ${remainingText}  •  Verso${scrollHint}${audioIcon}`,
      body: visibleBody,
      footer: `[B] ${tAgain}  [Y] ${tHard}  [A] ${tGood}  [X] ${tEasy}`,
      useBitmap,
      bitmapText: useBitmap ? combinedBitmap : undefined,
      bitmapItalic: Boolean(card.backItalic),
    };
  }
}
