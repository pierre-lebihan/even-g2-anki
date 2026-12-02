import './style.css';
import {
  fetchDeckCards,
  getActiveBridgeLabel,
  pushAnswer,
  pushSuspend,
  sendDebugLog,
  startNativeControllerLoop,
  syncDecks,
  triggerAnkiWebSync,
} from './anki/bridgeClient';
import { formatNextInterval } from './anki/sm2';
import { AnkiStore } from './anki/store';
import { CardAudioPlayer } from './audio/player';
import { G2Bridge } from './g2/bridge';
import { prefetchCardsForG2, renderImageUrlToG2Png, renderTextToG2Png } from './g2/glyphRenderer';
import {
  ACTION_LABELS,
  InputController,
  formatKeyCode,
  type ControllerState,
  type InputEvent,
} from './input/controller';
import type { ControllerAction, Deck, Rating } from './types';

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
const keymapListEl = document.getElementById('keymap-list') as HTMLDivElement;
const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
const btnSuspend = document.getElementById('btn-suspend') as HTMLButtonElement;
const btnDecksQuick = document.getElementById('btn-decks-quick') as HTMLButtonElement;
const btnReplayAudio = document.getElementById('btn-replay-audio') as HTMLButtonElement;
const btnAudioToggle = document.getElementById('btn-audio-toggle') as HTMLButtonElement;
const btnTestBeep = document.getElementById('btn-test-beep') as HTMLButtonElement;
const btnSync = document.getElementById('btn-sync') as HTMLButtonElement;
const btnResetKeys = document.getElementById('btn-reset-keys') as HTMLButtonElement;
const syncFeedback = document.getElementById('sync-feedback') as HTMLParagraphElement;
const controllerModeBadge = document.getElementById('controller-mode-badge') as HTMLSpanElement;

function markInputActivated(): void {
  audioPlayer.unlock();
  controller.focusDocument();
}

let refillInFlight = false;

async function openSelectedDeck(): Promise<void> {
  const deck = store.getSelectedDeck();
  if (!deck) return;
  if (deck.source === 'local-anki' && deck.remoteDeckId) {
    syncFeedback.textContent = `Chargement de « ${deck.name} »…`;
    try {
      const payload = await fetchDeckCards(deck.remoteDeckId, 40);
      if (payload.cards.length === 0) {
        syncFeedback.textContent = `Le paquet « ${deck.name} » n'a aucune carte due.`;
        return;
      }
      store.importDeck(payload.deck, payload.cards);
      const latestDeck = store.getSelectedDeck() ?? payload.deck;
      const totalDue = latestDeck.remoteDueCount ?? payload.cards.length;
      syncFeedback.textContent = `« ${deck.name} » prêt (${totalDue} à réviser) via ${getActiveBridgeLabel()}.`;
      sendDebugLog(`deck opened: ${deck.name} (${payload.cards.length} batch, ${totalDue} due)`);
    } catch (err) {
      if (store.hasLoadedCardsForDeck(deck.id)) {
        store.startSelectedDeck();
        return;
      }
      syncFeedback.textContent = `Erreur chargement : ${err instanceof Error ? err.message : String(err)}`;
    }
    return;
  }
  store.startSelectedDeck();
}

async function maybeRefillActiveDeck(deck: Deck | undefined): Promise<void> {
  if (refillInFlight || !deck || deck.source !== 'local-anki' || !deck.remoteDeckId) return;
  const { remaining } = store.getSessionProgress();
  const totalDue = deck.remoteDueCount ?? 0;
  if (remaining > 5 || totalDue <= remaining) return;

  refillInFlight = true;
  try {
    const payload = await fetchDeckCards(deck.remoteDeckId, 40);
    if (payload.cards.length > 0) {
      store.appendCardsToActiveDeck(deck.id, payload.cards);
    }
  } catch {
    // Keep active queue uninterrupted if refill fails offline
  } finally {
    refillInFlight = false;
  }
}

function goToDecksAndRefresh(): void {
  store.goToDecks();
  void syncDecks()
    .then((data) => {
      if (data.decks.length > 0) {
        store.setLocalAnkiCatalog(data.decks);
      }
    })
    .catch(() => {});
}

let lastTrackedCardId = '';
let cardShownAt = Date.now();

function handleRating(rating: Rating): void {
  const deck = store.getSelectedDeck();
  const elapsedMs = Math.min(60_000, Math.max(1000, Date.now() - cardShownAt));
  const result = store.rateCard(rating);
  if (result?.updatedCard) {
    void pushAnswer(
      result.updatedCard.noteId,
      result.updatedCard.cardOrd,
      rating,
      elapsedMs,
      deck?.remoteDeckId,
    ).then((res) => {
      if (res.ok) {
        if (res.counts && deck) {
          store.updateDeckCounts(deck.id, res.counts);
        }
        syncFeedback.textContent = 'Réponse enregistrée dans AnkiDroid ✓';
      } else if (res.error) {
        syncFeedback.textContent = `Synchro réponse échouée : ${res.error}`;
      }
    });
    void maybeRefillActiveDeck(store.getSelectedDeck());
  }
}

function handleSuspend(): void {
  const deck = store.getSelectedDeck();
  const suspended = store.suspendCurrentCard();
  if (suspended) {
    void pushSuspend(suspended.noteId, suspended.cardOrd, deck?.remoteDeckId).then((res) => {
      if (res.ok) {
        if (res.counts && deck) {
          store.updateDeckCounts(deck.id, res.counts);
        }
        syncFeedback.textContent = 'Carte suspendue dans AnkiDroid ✓';
      } else if (res.error) {
        syncFeedback.textContent = `Suspension échouée : ${res.error}`;
      }
    });
    void maybeRefillActiveDeck(store.getSelectedDeck());
  }
}

function replayCurrentCardAudio(): void {
  markInputActivated();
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
  if (store.isDisplaySleeping()) return;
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
    sendDebugLog(`auto-audio front: ${card.frontAudio[0]}`);
    audioPlayer.playQueue(card.frontAudio);
  } else if (screen === 'answer' && card.backAudio?.length) {
    sendDebugLog(`auto-audio back: ${card.backAudio[0]}`);
    audioPlayer.playQueue(card.backAudio);
  } else {
    audioPlayer.stop();
  }
}

function handleAction(event: InputEvent): void {
  markInputActivated();
  const detailText = event.detail ? ` (${event.detail})` : '';
  lastInputBadge.textContent = `${event.source}${detailText}`;
  sendDebugLog(`action=${event.action} source=${event.source}${detailText} screen=${store.getScreen()}`);

  const screen = store.getScreen();
  const action = event.action;

  if (action === 'toggleDisplay') {
    const sleeping = store.toggleDisplaySleep();
    if (sleeping) {
      audioPlayer.stop();
    } else {
      lastAutoAudioKey = '';
    }
    return;
  }

  // While the glasses display is asleep, ignore every other button to avoid accidental ratings
  if (store.isDisplaySleeping()) {
    return;
  }

  if (action === 'sync') {
    void runSync(true);
    return;
  }

  if (action === 'decks') {
    if (screen !== 'decks') {
      goToDecksAndRefresh();
    } else if (store.getBrowsePath().length > 0) {
      store.goToParentFolder();
    }
    return;
  }

  if (action === 'replayAudio') {
    replayCurrentCardAudio();
    return;
  }

  if (screen === 'decks') {
    if (action === 'up') {
      store.moveDeckCursor(-1);
    } else if (action === 'down') {
      store.moveDeckCursor(1);
    } else if (action === 'primary') {
      if (store.getSelectedTreeNode()?.hasChildren) {
        store.enterSelectedFolder();
      } else {
        void openSelectedDeck();
      }
    } else if (action === 'easy') {
      void openSelectedDeck();
    } else if (action === 'again' || action === 'undo') {
      store.goToParentFolder();
    }
    return;
  }

  if (screen === 'question') {
    if (action === 'up') {
      store.scrollCard(-1);
    } else if (action === 'down') {
      store.scrollCard(1);
    } else if (action === 'primary' || action === 'good') {
      store.flipCard();
    } else if (action === 'undo') {
      store.undoLastReview();
    } else if (action === 'suspend') {
      handleSuspend();
    }
    return;
  }

  if (screen === 'answer') {
    if (action === 'up') {
      store.scrollCard(-1);
    } else if (action === 'down') {
      store.scrollCard(1);
    } else if (action === 'again') handleRating('again');
    else if (action === 'hard') handleRating('hard');
    else if (action === 'good' || action === 'primary') handleRating('good');
    else if (action === 'easy') handleRating('easy');
    else if (action === 'undo') store.undoLastReview();
    else if (action === 'suspend') handleSuspend();
    return;
  }

  if (screen === 'done') {
    if (action === 'primary') {
      goToDecksAndRefresh();
    } else if (action === 'undo') {
      store.undoLastReview();
    }
  }
}

function renderQuickActions(): void {
  const screen = store.getScreen();
  quickRatingBar.innerHTML = '';

  if (screen === 'decks') {
    const node = store.getSelectedTreeNode();
    if (node?.hasChildren) {
      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'btn btn-primary';
      expandBtn.textContent = 'Ouvrir le dossier (A)';
      expandBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Ouvrir'));
      quickRatingBar.appendChild(expandBtn);

      const reviewAllBtn = document.createElement('button');
      reviewAllBtn.type = 'button';
      reviewAllBtn.className = 'btn btn-secondary';
      reviewAllBtn.textContent = 'Tout réviser (X)';
      reviewAllBtn.addEventListener('click', () =>
        controller.triggerVirtual('easy', 'Tout réviser'),
      );
      quickRatingBar.appendChild(reviewAllBtn);
    } else {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-primary';
      openBtn.textContent = 'Réviser ce paquet (A)';
      openBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Réviser'));
      quickRatingBar.appendChild(openBtn);
    }

    if (store.getBrowsePath().length > 0) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn btn-ghost';
      backBtn.textContent = '← Dossier parent (B)';
      backBtn.addEventListener('click', () => controller.triggerVirtual('again', 'Parent'));
      quickRatingBar.appendChild(backBtn);
    }
    return;
  }

  if (screen === 'question') {
    const showBtn = document.createElement('button');
    showBtn.type = 'button';
    showBtn.className = 'btn btn-primary';
    showBtn.textContent = 'Afficher la réponse (A)';
    showBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Voir réponse'));
    quickRatingBar.appendChild(showBtn);
    return;
  }

  if (screen === 'answer') {
    const card = store.getCurrentCard();
    if (!card) return;
    const now = Date.now();
    const ratings: Array<{ rating: Rating; label: string; key: string; cls: string }> = [
      { rating: 'again', label: 'Revoir', key: 'B', cls: 'btn-danger' },
      { rating: 'hard', label: 'Difficile', key: 'Y', cls: 'btn-warn' },
      { rating: 'good', label: 'Bien', key: 'A', cls: 'btn-primary' },
      { rating: 'easy', label: 'Facile', key: 'X', cls: 'btn-secondary' },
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
  decksBtn.textContent = 'Retour aux paquets (A)';
  decksBtn.addEventListener('click', () => controller.triggerVirtual('primary', 'Paquets'));
  quickRatingBar.appendChild(decksBtn);
}

let previewRenderSeq = 0;

function renderUI(): void {
  const payload = store.getG2ViewPayload();
  hudHeader.textContent = payload.header;
  hudFooter.textContent = payload.footer;

  const seq = ++previewRenderSeq;
  if (payload.blank) {
    hudHeader.textContent = '💤 Affichage en veille';
    hudFooter.textContent = '[★ / R1] Rallumer';
    hudBody.textContent = '';
  } else if (payload.imageUrl) {
    hudBody.textContent = `Chargement…\n${payload.imageCaption ?? payload.body}`;
    const imageUrl = payload.imageUrl;
    void renderImageUrlToG2Png(imageUrl, { occlusion: payload.imageOcclusion })
      .then(({ dataUrl }) => {
        if (seq !== previewRenderSeq || !dataUrl) return;
        const wrap = document.createElement('div');
        wrap.className = 'hud-photo-wrap';
        const img = document.createElement('img');
        img.className = 'hud-photo';
        img.src = dataUrl;
        img.alt = 'Image de la carte';
        const caption = document.createElement('div');
        caption.className = 'hud-photo-caption';
        caption.textContent = payload.imageCaption ?? payload.body;
        wrap.append(img, caption);
        hudBody.replaceChildren(wrap);
      })
      .catch((err: unknown) => {
        sendDebugLog(`image KO ${imageUrl}: ${String(err)}`);
      });
  } else if (payload.useBitmap && payload.bitmapText) {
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

  const screen = store.getScreen();
  const currentCard = store.getCurrentCard();
  if (screen === 'question' && currentCard && currentCard.id !== lastTrackedCardId) {
    lastTrackedCardId = currentCard.id;
    cardShownAt = Date.now();
  } else if (screen !== 'question' && screen !== 'answer') {
    lastTrackedCardId = '';
  }
  btnUndo.disabled = !store.canUndo();
  btnSuspend.disabled = screen !== 'question' && screen !== 'answer';
  btnReplayAudio.disabled =
    (screen === 'question' && !currentCard?.frontAudio?.length) ||
    (screen === 'answer' && !(currentCard?.backAudio?.length || currentCard?.frontAudio?.length)) ||
    (screen !== 'question' && screen !== 'answer');

  renderQuickActions();
  syncAutoAudio();
  prefetchCardsForG2(store.getUpcomingCards(5));
  void g2.render(payload);
}

let nativeControllerActive = false;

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
    padStatusPill.textContent = `8BitDo : ${state.gamepadName.slice(0, 20)}`;
    padStatusPill.className = 'pill pill-ok';
    controllerModeBadge.textContent = 'Gamepad actif';
  } else if (nativeControllerActive) {
    padStatusPill.textContent = '8BitDo : Sans contact actif ✓';
    padStatusPill.className = 'pill pill-ok';
    controllerModeBadge.textContent = 'Pont Android ✓';
  } else {
    padStatusPill.textContent = '8BitDo : Mode K (clavier) / Gamepad';
    padStatusPill.className = 'pill pill-neutral';
    controllerModeBadge.textContent = 'Mode K / D';
  }
}

let cloudRefreshTimers: number[] = [];

function clearCloudRefreshTimers(): void {
  for (const id of cloudRefreshTimers) {
    window.clearTimeout(id);
  }
  cloudRefreshTimers = [];
}

async function runSync(forceRefresh: boolean): Promise<void> {
  btnSync.disabled = true;
  clearCloudRefreshTimers();
  syncFeedback.textContent = forceRefresh
    ? 'Synchro AnkiWeb (envoi + réception) en cours…'
    : 'Synchronisation Anki en cours…';
  try {
    let cloudSyncStarted = false;
    if (forceRefresh) {
      store.clearLoadedCardsForLocalDecks();
      store.setTransientBanner('Synchro AnkiWeb (envoi/récep)…');
      const cloud = await triggerAnkiWebSync();
      cloudSyncStarted = cloud.ok;
    }

    const data = await syncDecks();
    const decks = data.decks;
    if (decks.length === 0) {
      syncFeedback.textContent = 'Aucun paquet trouvé.';
      store.setTransientBanner(null);
      return;
    }
    store.setLocalAnkiCatalog(decks);

    if (forceRefresh && cloudSyncStarted) {
      syncFeedback.textContent =
        'Synchro AnkiWeb (envoi + réception) lancée — actualisation…';
      sendDebugLog(`sync cloud triggered: ${decks.length} decks`);
      const refreshQuietly = () => {
        void syncDecks()
          .then((next) => {
            if (next.decks.length > 0) {
              store.setLocalAnkiCatalog(next.decks);
            }
          })
          .catch(() => {});
      };
      cloudRefreshTimers.push(window.setTimeout(refreshQuietly, 3500));
      cloudRefreshTimers.push(
        window.setTimeout(() => {
          store.setTransientBanner(null);
          refreshQuietly();
          syncFeedback.textContent = `${getActiveBridgeLabel()} — AnkiWeb synchronisé (${decks.length} paquets).`;
        }, 8000),
      );
    } else {
      if (forceRefresh) {
        cloudRefreshTimers.push(
          window.setTimeout(() => store.setTransientBanner(null), 1500),
        );
      }
      syncFeedback.textContent = `${getActiveBridgeLabel()} — ${decks.length} paquets synchronisés (visibles dans les lunettes).`;
      sendDebugLog(`sync ok: ${getActiveBridgeLabel()}, ${decks.length} decks`);
    }
  } catch (err) {
    store.setTransientBanner(null);
    syncFeedback.textContent = `Pont Anki indisponible (${err instanceof Error ? err.message : String(err)}).`;
    sendDebugLog(`sync err: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    btnSync.disabled = false;
    controller.focusDocument();
  }
}

// Wire store & controllers
store.subscribe(renderUI);
controller.onAction(handleAction);
controller.onStateChange(renderKeymap);
controller.onRawKey((rawInfo) => {
  markInputActivated();
  lastInputBadge.textContent = rawInfo;
  sendDebugLog(rawInfo);
});

g2.onStatusChange((status) => {
  g2StatusPill.textContent =
    status.mode === 'connected'
      ? 'G2 : Connecté'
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
  controller.focusDocument();
  if (action === 'decks') {
    lastInputBadge.textContent = `glasses (${detail})`;
    if (store.getScreen() !== 'decks') {
      goToDecksAndRefresh();
    } else if (store.getBrowsePath().length > 0) {
      store.goToParentFolder();
    } else {
      void g2.requestExit();
    }
    return;
  }
  controller.triggerFromGlasses(action, detail);
});

btnTestBeep.addEventListener('click', () => {
  markInputActivated();
  audioPlayer.playTestBeep();
});

btnUndo.addEventListener('click', () => {
  markInputActivated();
  store.undoLastReview();
});

btnSuspend.addEventListener('click', () => {
  markInputActivated();
  handleSuspend();
});

btnDecksQuick.addEventListener('click', () => {
  markInputActivated();
  goToDecksAndRefresh();
});

btnReplayAudio.addEventListener('click', () => {
  replayCurrentCardAudio();
});

btnAudioToggle.addEventListener('click', () => {
  markInputActivated();
  const next = !audioPlayer.isEnabled();
  audioPlayer.setEnabled(next);
  btnAudioToggle.textContent = next ? '🔊 Son : ON' : '🔇 Son : OFF';
  if (next) {
    replayCurrentCardAudio();
  }
});

btnSync.addEventListener('click', () => {
  markInputActivated();
  void runSync(true);
});

btnResetKeys.addEventListener('click', () => {
  controller.resetBindings();
});

window.addEventListener('pointerdown', markInputActivated, { passive: true });
window.addEventListener('keydown', markInputActivated, { capture: true, passive: true });
window.addEventListener('focus', () => controller.focusDocument());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    controller.focusDocument();
  }
});

audioPlayer.onStatusChange((info) => {
  if (info) {
    lastInputBadge.textContent = info;
    sendDebugLog(`audio: ${info}`);
  }
});

// Boot
controller.start();
startNativeControllerLoop(
  (action, detail) => {
    controller.triggerNative(action, detail);
  },
  (enabled) => {
    if (nativeControllerActive !== enabled) {
      nativeControllerActive = enabled;
      renderKeymap(controller.getState());
    }
  },
);
renderUI();
void g2.init(store.getG2ViewPayload()).then(() => {
  controller.focusDocument();
});
window.setTimeout(() => controller.focusDocument(), 150);
window.setTimeout(() => controller.focusDocument(), 500);
window.setTimeout(() => controller.focusDocument(), 1200);
void runSync(false);
