import './style.css';
import {
  DEFAULT_ANKICONNECT_URL,
  answerCard,
  fetchDecks,
  fetchDueCards,
  parseAnkiTextExport,
} from './anki/ankiConnect';
import { formatNextInterval } from './anki/sm2';
import { AnkiStore } from './anki/store';
import { CardAudioPlayer } from './audio/player';
import { G2Bridge } from './g2/bridge';
import { renderTextToG2Png } from './g2/glyphRenderer';
import {
  ACTION_LABELS,
  InputController,
  formatKeyCode,
  type ControllerState,
  type InputEvent,
} from './input/controller';
import type { Card, ControllerAction, Deck, Rating } from './types';

interface LocalAnkiDeckSummary {
  id: string;
  name: string;
  totalCards: number;
  dueCards: number;
}

const store = new AnkiStore();
const controller = new InputController();
const g2 = new G2Bridge();
const audioPlayer = new CardAudioPlayer();

const g2StatusPill = document.getElementById('g2-status-pill') as HTMLSpanElement;
const padStatusPill = document.getElementById('pad-status-pill') as HTMLSpanElement;
const sessionPill = document.getElementById('session-pill') as HTMLSpanElement;
const lastInputBadge = document.getElementById('last-input-badge') as HTMLSpanElement;
const hudHeader = document.getElementById('hud-header') as HTMLDivElement;
const hudBody = document.getElementById('hud-body') as HTMLDivElement;
const hudFooter = document.getElementById('hud-footer') as HTMLDivElement;
const quickRatingBar = document.getElementById('quick-rating-bar') as HTMLDivElement;
const deckListEl = document.getElementById('deck-list') as HTMLUListElement;
const keymapListEl = document.getElementById('keymap-list') as HTMLDivElement;
const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
const btnSuspend = document.getElementById('btn-suspend') as HTMLButtonElement;
const btnDecksQuick = document.getElementById('btn-decks-quick') as HTMLButtonElement;
const btnAudioToggle = document.getElementById('btn-audio-toggle') as HTMLButtonElement;
const btnBackDecks = document.getElementById('btn-back-decks') as HTMLButtonElement;
const btnResetDeck = document.getElementById('btn-reset-deck') as HTMLButtonElement;
const btnResetKeys = document.getElementById('btn-reset-keys') as HTMLButtonElement;
const fileInput = document.getElementById('anki-file-input') as HTMLInputElement;
const ankiConnectUrlInput = document.getElementById('ankiconnect-url') as HTMLInputElement;
const btnAnkiConnectSync = document.getElementById('btn-ankiconnect-sync') as HTMLButtonElement;
const ankiConnectDecksRow = document.getElementById('ankiconnect-decks') as HTMLDivElement;
const btnLocalAnkiLoad = document.getElementById('btn-local-anki-load') as HTMLButtonElement;
const localAnkiDecksRow = document.getElementById('local-anki-decks') as HTMLDivElement;
const syncFeedback = document.getElementById('sync-feedback') as HTMLParagraphElement;

function getAnkiConnectUrl(): string {
  return ankiConnectUrlInput.value.trim() || DEFAULT_ANKICONNECT_URL;
}

function handleRating(rating: Rating): void {
  const result = store.rateCard(rating);
  if (result?.updatedCard.ankiCardId) {
    // Best-effort background sync back to AnkiConnect if card came from there
    void answerCard(result.updatedCard.ankiCardId, rating, getAnkiConnectUrl()).catch(() => {
      // Local review already recorded; ignore offline sync error
    });
  }
}

function replayCurrentCardAudio(): void {
  audioPlayer.unlock();
  const screen = store.getScreen();
  const card = store.getCurrentCard();
  if (!card) return;
  if (screen === 'question') {
    audioPlayer.playQueue(card.frontAudio);
  } else if (screen === 'answer') {
    const tracks = card.backAudio?.length ? card.backAudio : card.frontAudio;
    audioPlayer.playQueue(tracks);
  }
}

let lastAutoAudioKey = '';
function syncAutoAudio(): void {
  const screen = store.getScreen();
  const card = store.getCurrentCard();
  if (!card || (screen !== 'question' && screen !== 'answer')) {
    lastAutoAudioKey = '';
    audioPlayer.stop();
    return;
  }

  const key = `${card.id}:${screen}`;
  if (key === lastAutoAudioKey) return;
  lastAutoAudioKey = key;

  if (screen === 'question' && card.frontAudio?.length) {
    audioPlayer.playQueue(card.frontAudio);
  } else if (screen === 'answer' && card.backAudio?.length) {
    audioPlayer.playQueue(card.backAudio);
  }
}

function handleAction(event: InputEvent): void {
  audioPlayer.unlock();
  const detailText = event.detail ? ` (${event.detail})` : '';
  lastInputBadge.textContent = `${event.source}${detailText}`;

  const screen = store.getScreen();
  const action = event.action;

  if (action === 'decks') {
    store.goToDecks();
    return;
  }

  if (action === 'replayAudio') {
    replayCurrentCardAudio();
    return;
  }

  if (screen === 'decks') {
    if (action === 'up') store.moveDeckCursor(-1);
    else if (action === 'down') store.moveDeckCursor(1);
    else if (action === 'primary') void openSelectedDeck();
    return;
  }

  if (screen === 'question') {
    if (action === 'primary' || action === 'good') {
      store.flipCard();
    } else if (action === 'undo') {
      store.undoLastReview();
    } else if (action === 'suspend') {
      store.suspendCurrentCard();
    }
    return;
  }

  if (screen === 'answer') {
    if (action === 'again') handleRating('again');
    else if (action === 'hard') handleRating('hard');
    else if (action === 'good' || action === 'primary') handleRating('good');
    else if (action === 'easy') handleRating('easy');
    else if (action === 'undo') store.undoLastReview();
    else if (action === 'suspend') store.suspendCurrentCard();
    return;
  }

  if (screen === 'done') {
    if (action === 'primary') {
      store.goToDecks();
    } else if (action === 'undo') {
      store.undoLastReview();
    }
  }
}

function renderQuickActions(): void {
  const screen = store.getScreen();
  quickRatingBar.innerHTML = '';

  if (screen === 'decks') {
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-primary';
    openBtn.textContent = 'Ouvrir le paquet sélectionné (A / Espace)';
    openBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Ouvrir'));
    quickRatingBar.appendChild(openBtn);
    return;
  }

  if (screen === 'question') {
    const showBtn = document.createElement('button');
    showBtn.type = 'button';
    showBtn.className = 'btn btn-primary';
    showBtn.textContent = 'Afficher la réponse (A / Espace)';
    showBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Voir réponse'));
    quickRatingBar.appendChild(showBtn);
    return;
  }

  if (screen === 'answer') {
    const card = store.getCurrentCard();
    if (!card) return;
    const now = Date.now();
    const ratings: Array<{ rating: Rating; label: string; key: string; cls: string }> = [
      { rating: 'again', label: 'Revoir', key: 'B / 1', cls: 'btn-danger' },
      { rating: 'hard', label: 'Difficile', key: 'X / 2', cls: 'btn-warn' },
      { rating: 'good', label: 'Bien', key: 'A / Y / 3', cls: 'btn-primary' },
      { rating: 'easy', label: 'Facile', key: 'R / 4', cls: 'btn-secondary' },
    ];
    for (const item of ratings) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${item.cls}`;
      const interval = formatNextInterval(card, item.rating, now);
      btn.textContent = `${item.label} (${interval}) [${item.key}]`;
      btn.addEventListener('click', () => controller.triggerVirtual(item.rating, item.label));
      quickRatingBar.appendChild(btn);
    }
    return;
  }

  const decksBtn = document.createElement('button');
  decksBtn.type = 'button';
  decksBtn.className = 'btn btn-primary';
  decksBtn.textContent = 'Retour aux paquets (A / Espace)';
  decksBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Paquets'));
  quickRatingBar.appendChild(decksBtn);
}

function renderDecks(): void {
  const decks = store.getDecks();
  const selectedIdx = store.getSelectedDeckIndex();
  const now = Date.now();
  deckListEl.innerHTML = '';

  decks.forEach((deck, index) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `deck-item${index === selectedIdx ? ' selected' : ''}`;

    const titleSpan = document.createElement('span');
    titleSpan.textContent = deck.name;

    const counts = store.getDeckCounts(deck, now);
    const metaSpan = document.createElement('span');
    metaSpan.className = 'deck-meta';
    metaSpan.textContent = `${counts.due} à revoir / ${counts.total}`;

    btn.append(titleSpan, metaSpan);
    btn.addEventListener('click', () => {
      store.moveDeckCursor(index - store.getSelectedDeckIndex());
      void openSelectedDeck();
    });
    li.appendChild(btn);
    deckListEl.appendChild(li);
  });
}

let previewRenderSeq = 0;

function renderUI(): void {
  const payload = store.getG2ViewPayload();
  hudHeader.textContent = payload.header;
  hudFooter.textContent = payload.footer;

  const seq = ++previewRenderSeq;
  if (payload.useBitmap && payload.bitmapText) {
    hudBody.textContent = payload.bitmapText;
    void renderTextToG2Png(payload.bitmapText, { italic: payload.bitmapItalic }).then(
      ({ dataUrl }) => {
        if (seq !== previewRenderSeq || !dataUrl) return;
        const wrap = document.createElement('div');
        wrap.className = 'hud-bitmap-wrap';
        const img = document.createElement('img');
        img.className = 'hud-bitmap';
        img.src = dataUrl;
        img.alt = payload.bitmapText ?? '';
        wrap.appendChild(img);
        hudBody.replaceChildren(wrap);
      },
    );
  } else {
    hudBody.textContent = payload.body;
  }

  const progress = store.getSessionProgress();
  sessionPill.textContent = `${progress.reviewedToday} révisée${progress.reviewedToday > 1 ? 's' : ''}`;
  btnUndo.disabled = !store.canUndo();
  const screen = store.getScreen();
  btnSuspend.disabled = screen !== 'question' && screen !== 'answer';

  renderQuickActions();
  renderDecks();
  syncAutoAudio();
  void g2.render(payload);
}

function renderKeymap(state: ControllerState): void {
  keymapListEl.innerHTML = '';

  const actions = Object.keys(ACTION_LABELS) as ControllerAction[];
  for (const action of actions) {
    const row = document.createElement('div');
    row.className = 'keymap-row';

    const info = document.createElement('div');
    info.className = 'keymap-info';

    const label = document.createElement('span');
    label.className = 'keymap-label';
    label.textContent = ACTION_LABELS[action];

    const keys = document.createElement('span');
    keys.className = 'keymap-keys';
    keys.textContent = state.bindings[action].map(formatKeyCode).join(' · ');

    info.append(label, keys);

    const captureBtn = document.createElement('button');
    captureBtn.type = 'button';
    const isCapturing = state.capturingAction === action;
    captureBtn.className = `btn btn-sm ${isCapturing ? 'btn-primary' : 'btn-ghost'}`;
    captureBtn.textContent = isCapturing ? 'Appuyez…' : 'Attribuer';
    captureBtn.addEventListener('click', () => controller.startCapture(action));

    row.append(info, captureBtn);
    keymapListEl.appendChild(row);
  }

  if (state.gamepadName) {
    padStatusPill.textContent = `8BitDo Gamepad : ${state.gamepadName.slice(0, 24)}`;
    padStatusPill.className = 'pill pill-ok';
  } else {
    padStatusPill.textContent = '8BitDo : Mode K (clavier) ou Gamepad';
    padStatusPill.className = 'pill pill-neutral';
  }
}

// Wire store & controllers
store.subscribe(renderUI);
controller.onAction(handleAction);
controller.onStateChange(renderKeymap);

g2.onStatusChange((status) => {
  g2StatusPill.textContent =
    status.mode === 'connected'
      ? 'G2 : Connecté (Simulateur / Lunettes)'
      : status.mode === 'connecting'
        ? 'G2 : Connexion…'
        : 'G2 : Aperçu navigateur';
  g2StatusPill.className =
    status.mode === 'connected'
      ? 'pill pill-ok'
      : status.mode === 'connecting'
        ? 'pill pill-warn'
        : 'pill pill-neutral';
  g2StatusPill.title = status.message;
});

g2.onGlassesAction((action, detail) => {
  controller.triggerFromGlasses(action, detail);
});

// Wire virtual 8BitDo Micro buttons
document.querySelectorAll<HTMLButtonElement>('.pad-btn[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const action = btn.dataset.action as ControllerAction | undefined;
    const label = btn.dataset.label;
    if (action) {
      controller.triggerVirtual(action, label);
    }
  });
});

btnUndo.addEventListener('click', () => {
  audioPlayer.unlock();
  store.undoLastReview();
});

btnSuspend.addEventListener('click', () => {
  audioPlayer.unlock();
  store.suspendCurrentCard();
});

btnDecksQuick.addEventListener('click', () => {
  audioPlayer.unlock();
  store.goToDecks();
});

btnAudioToggle.addEventListener('click', () => {
  audioPlayer.unlock();
  const next = !audioPlayer.isEnabled();
  audioPlayer.setEnabled(next);
  btnAudioToggle.textContent = next ? '🔊 Son : ON' : '🔇 Son : OFF';
  if (next) {
    replayCurrentCardAudio();
  }
});

window.addEventListener('pointerdown', () => audioPlayer.unlock(), { passive: true });
window.addEventListener('keydown', () => audioPlayer.unlock(), { passive: true });

audioPlayer.onStatusChange((info) => {
  if (info) {
    lastInputBadge.textContent = info;
  }
});

btnBackDecks.addEventListener('click', () => {
  store.goToDecks();
});

btnResetDeck.addEventListener('click', () => {
  store.resetDeckProgress();
});

btnResetKeys.addEventListener('click', () => {
  controller.resetBindings();
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const { deck, cards } = parseAnkiTextExport(text, file.name);
    if (cards.length === 0) {
      syncFeedback.textContent = 'Aucune carte trouvée dans ce fichier (format attendu : Recto [Tab] Verso).';
      return;
    }
    store.importDeck(deck, cards);
    syncFeedback.textContent = `Paquet « ${deck.name} » importé (${cards.length} cartes).`;
  } catch (err) {
    syncFeedback.textContent = `Erreur d'import : ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    fileInput.value = '';
  }
});

btnAnkiConnectSync.addEventListener('click', async () => {
  const url = getAnkiConnectUrl();
  syncFeedback.textContent = 'Connexion à AnkiConnect…';
  ankiConnectDecksRow.innerHTML = '';

  try {
    const deckNames = await fetchDecks(url);
    if (deckNames.length === 0) {
      syncFeedback.textContent = 'Aucun paquet trouvé sur AnkiConnect.';
      return;
    }
    syncFeedback.textContent = `${deckNames.length} paquet(s) trouvé(s). Cliquez sur un paquet pour charger ses cartes :`;
    for (const name of deckNames.slice(0, 12)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm btn-secondary';
      btn.textContent = name;
      btn.addEventListener('click', async () => {
        syncFeedback.textContent = `Chargement de « ${name} »…`;
        try {
          const { deck, cards } = await fetchDueCards(name, url);
          store.importDeck(deck, cards);
          syncFeedback.textContent = `Paquet « ${name} » synchronisé (${cards.length} cartes à revoir).`;
        } catch (err) {
          syncFeedback.textContent = `Erreur de chargement : ${err instanceof Error ? err.message : String(err)}`;
        }
      });
      ankiConnectDecksRow.appendChild(btn);
    }
  } catch (err) {
    syncFeedback.textContent =
      `Impossible de joindre ${url}. Vérifiez AnkiConnect (CORS autorisé) ou utilisez l'import .txt/.tsv. (${
        err instanceof Error ? err.message : String(err)
      })`;
  }
});

async function openLocalAnkiDeck(d: { id: string; name: string }): Promise<void> {
  syncFeedback.textContent = `Chargement de « ${d.name} »…`;
  try {
    const res = await fetch(
      `/api/local-anki/cards?deckId=${encodeURIComponent(d.id)}&limit=40`,
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = (await res.json()) as { deck: Deck; cards: Card[] };
    if (payload.cards.length === 0) {
      syncFeedback.textContent = `Le paquet « ${d.name} » n'a aucune carte à afficher.`;
      return;
    }
    store.importDeck(payload.deck, payload.cards);
    syncFeedback.textContent = `Paquet Anki réel « ${d.name} » chargé (${payload.cards.length} cartes).`;
  } catch (err) {
    syncFeedback.textContent = `Erreur chargement paquet : ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function openSelectedDeck(): Promise<void> {
  const deck = store.getSelectedDeck();
  if (!deck) return;
  if (
    deck.source === 'local-anki' &&
    deck.remoteDeckId &&
    !store.hasLoadedCardsForDeck(deck.id)
  ) {
    await openLocalAnkiDeck({ id: deck.remoteDeckId, name: deck.name });
    return;
  }
  store.startSelectedDeck();
}

async function loadLocalAnkiDecks(silentOnError: boolean): Promise<void> {
  if (!silentOnError) {
    syncFeedback.textContent = 'Lecture de la collection Anki locale…';
  }
  try {
    const response = await fetch('/api/local-anki/decks');
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = (await response.json()) as {
      profile: string;
      decks: LocalAnkiDeckSummary[];
    };

    localAnkiDecksRow.innerHTML = '';
    const nonEmpty = data.decks.slice(0, 15);
    if (nonEmpty.length === 0) {
      if (!silentOnError) {
        syncFeedback.textContent = 'Aucun paquet trouvé dans Anki local.';
      }
      return;
    }

    store.setLocalAnkiCatalog(nonEmpty);

    for (const d of nonEmpty) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm btn-secondary';
      btn.textContent = `${d.name} (${d.dueCards}/${d.totalCards})`;
      btn.addEventListener('click', () => {
        void openLocalAnkiDeck(d);
      });
      localAnkiDecksRow.appendChild(btn);
    }

    if (!silentOnError) {
      syncFeedback.textContent = `Profil Anki « ${data.profile} » : ${data.decks.length} paquet(s) détecté(s).`;
    }
  } catch (err) {
    if (!silentOnError) {
      syncFeedback.textContent = `Anki local indisponible : ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

btnLocalAnkiLoad.addEventListener('click', () => {
  void loadLocalAnkiDecks(false);
});

controller.onRawKey((rawInfo) => {
  lastInputBadge.textContent = rawInfo;
});

// Boot
controller.start();
renderUI();
void g2.init(store.getG2ViewPayload());
void loadLocalAnkiDecks(true);
