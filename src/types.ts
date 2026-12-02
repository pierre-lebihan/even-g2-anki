export type Rating = 'again' | 'hard' | 'good' | 'easy';

export type Screen = 'decks' | 'question' | 'answer' | 'done';

export type ControllerAction =
  | 'primary'
  | 'again'
  | 'hard'
  | 'good'
  | 'easy'
  | 'up'
  | 'down'
  | 'undo'
  | 'decks'
  | 'sync'
  | 'suspend'
  | 'replayAudio'
  | 'toggleDisplay';

export type KeyBindings = Record<ControllerAction, string[]>;

export interface ImageOcclusionShape {
  ord: number;
  shape: 'rect' | 'ellipse' | 'poly';
  left: number;
  top: number;
  width: number;
  height: number;
  hideAll: boolean;
}

export interface ImageOcclusionData {
  activeOrd: number;
  shapes: ImageOcclusionShape[];
}

export interface Card {
  id: string;
  deckId: string;
  front: string;
  back: string;
  frontAudio?: string[];
  backAudio?: string[];
  frontImages?: string[];
  backImages?: string[];
  imageOcclusion?: ImageOcclusionData;
  frontItalic?: boolean;
  backItalic?: boolean;
  isItalic?: boolean;
  suspended?: boolean;
  tags?: string[];
  /** Exact per-button interval labels from AnkiDroid (FSRS/SM-2) */
  nextReviewTimes?: Partial<Record<Rating, string>>;
  /** SM-2 scheduling state */
  reps: number;
  intervalDays: number;
  ease: number;
  lapses: number;
  dueAt: number;
  /** Optional AnkiConnect card ID for remote sync */
  ankiCardId?: number;
  /** Optional Anki note ID and card ordinal for AnkiDroid sync */
  noteId?: number;
  cardOrd?: number;
}

export interface Deck {
  id: string;
  name: string;
  source: 'demo' | 'import' | 'ankiconnect' | 'local-anki';
  remoteDeckId?: string;
  remoteNewCount?: number;
  remoteLearnCount?: number;
  remoteReviewCount?: number;
  remoteDueCount?: number;
  remoteTotalCount?: number;
}

export interface ReviewSnapshot {
  kind: 'rate' | 'suspend';
  card: Card;
  previousIndex: number;
  previousScreen: Screen;
  reviewedTodayDelta: number;
}

export interface G2ViewPayload {
  screen: Screen;
  header: string;
  body: string;
  footer: string;
  useBitmap?: boolean;
  bitmapText?: string;
  bitmapItalic?: boolean;
  /** Card image (flag, map…) to render in the G2 image container */
  imageUrl?: string;
  /** Optional Image Occlusion masks (full masked map on front, zoomed reveal on back) */
  imageOcclusion?: {
    activeOrd: number;
    shapes: ImageOcclusionShape[];
    reveal: boolean;
  };
  /** Short text shown next to the image */
  imageCaption?: string;
  /** Display sleeping: glasses show nothing */
  blank?: boolean;
}
