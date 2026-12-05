import { startNativeControllerLoop } from '../anki/bridgeClient';
import { G2Bridge } from '../g2/bridge';
import type { ControllerAction, G2ViewPayload } from '../types';
import { importEpub, type Book } from './epub';
import { loadBookPage, loadReading, openLibrary, saveReading } from './storage';
import './style.css';

const file = document.querySelector<HTMLInputElement>('#book-file')!;
const bookSection = document.querySelector<HTMLElement>('#book')!;
const title = document.querySelector<HTMLElement>('#book-title')!;
const pageLabel = document.querySelector<HTMLElement>('#book-page')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const previous = document.querySelector<HTMLButtonElement>('#previous')!;
const next = document.querySelector<HTMLButtonElement>('#next')!;
const display = document.querySelector<HTMLButtonElement>('#display')!;
const jump = document.querySelector<HTMLFormElement>('#jump')!;
const jumpPage = document.querySelector<HTMLInputElement>('#jump-page')!;
const jumpButton = jump.querySelector<HTMLButtonElement>('button')!;
const g2Status = document.querySelector<HTMLElement>('#g2-status')!;
const controllerStatus = document.querySelector<HTMLElement>('#controller-status')!;

const g2 = new G2Bridge();
const keyboardActions: Partial<Record<string, { action: ControllerAction; detail: string }>> = {
  ArrowUp: { action: 'up', detail: '↑' },
  ArrowLeft: { action: 'undo', detail: '←' },
  KeyC: { action: 'up', detail: 'C' },
  KeyK: { action: 'undo', detail: 'K' },
  KeyL: { action: 'undo', detail: 'L' },
  ArrowDown: { action: 'down', detail: '↓' },
  ArrowRight: { action: 'toggleDisplay', detail: 'R1' },
  KeyD: { action: 'down', detail: 'D' },
  KeyM: { action: 'toggleDisplay', detail: 'M' },
  KeyR: { action: 'toggleDisplay', detail: 'R1' },
  KeyO: { action: 'sync', detail: '+' },
  KeyN: { action: 'decks', detail: '−' },
  KeyH: { action: 'sync', detail: 'H' },
};
let db: IDBDatabase | undefined;
let book: Book | undefined;
let currentFileName: string | undefined;
let page = 0;
let hidden = false;
let importing = false;
let nativeReady = false;

function payload(): G2ViewPayload {
  if (hidden) return { screen: 'question', header: '', body: '', footer: '', blank: true };
  return {
    screen: 'question',
    header: book ? Array.from(book.title).slice(0, 40).join('') : 'Even G2 Reader',
    body: book?.pages[page] ?? 'Ouvre un EPUB sur ton téléphone.',
    footer: book ? `${page + 1} / ${book.pages.length}` : '',
  };
}

function render(): void {
  bookSection.hidden = !book;
  title.textContent = book?.title ?? '';
  pageLabel.textContent = book ? `Page ${page + 1} sur ${book.pages.length}` : '';
  previous.disabled = !book || page === 0 || hidden || importing;
  next.disabled = !book || page === book.pages.length - 1 || hidden || importing;
  jumpPage.max = String(book?.pages.length ?? 1);
  jumpPage.placeholder = book ? String(page + 1) : '';
  jumpPage.disabled = !book || importing;
  jumpButton.disabled = jumpPage.disabled;
  display.textContent = hidden ? 'Rétablir l’affichage' : 'Masquer l’affichage';
  void g2.render(payload());
}

function goToPage(target: number): void {
  if (!book || importing || !Number.isInteger(target) || target < 0 || target >= book.pages.length) return;
  page = target;
  if (db) {
    void saveReading(db, page, undefined, { title: book.title, fileName: currentFileName }).catch(() => {
      notice.textContent = 'La position de lecture n’a pas pu être enregistrée.';
    });
  }
  render();
}

function isShoulderR(action: ControllerAction, detail?: string): boolean {
  if (action !== 'toggleDisplay') return false;
  return detail === 'R1' || detail === 'M';
}

function act(action: ControllerAction, detail?: string): void {
  if (!book) return;
  // + / - / long-press R2 / UI button toggle display sleep
  if (
    action === 'sync' ||
    action === 'decks' ||
    (action === 'toggleDisplay' && !isShoulderR(action, detail))
  ) {
    hidden = !hidden;
    render();
    return;
  }
  if (hidden) return;
  // L (undo) or ↑ = previous page ; R (R1 / M) or ↓ = next page
  if (action === 'undo' || action === 'up') {
    goToPage(page - 1);
  } else if (isShoulderR(action, detail) || action === 'down') {
    goToPage(page + 1);
  }
}

file.disabled = true;
file.addEventListener('change', async () => {
  const selected = file.files?.[0];
  if (!selected || !db) return;
  file.disabled = importing = true;
  notice.textContent = 'Import en cours…';
  render();
  let opened = false;
  try {
    const imported = await importEpub(selected);
    const savedPage = await loadBookPage(db, imported.title, selected.name);
    const restoredPage = Math.max(0, Math.min(savedPage, imported.pages.length - 1));
    await saveReading(db, restoredPage, imported, { title: imported.title, fileName: selected.name });
    book = imported;
    currentFileName = selected.name;
    page = restoredPage;
    hidden = false;
    jumpPage.value = '';
    opened = true;
    notice.textContent =
      restoredPage > 0 ? `Reprise à la page ${restoredPage + 1} sur ${imported.pages.length}.` : '';
  } catch (error) {
    notice.textContent = error instanceof Error ? error.message : 'Impossible d’ouvrir cet EPUB.';
  } finally {
    file.value = '';
    file.disabled = importing = false;
    render();
    if (opened) {
      bookSection.focus({ preventScroll: true });
      if (!nativeReady) controller.reconnect();
    }
  }
});

previous.addEventListener('click', () => act('undo', 'L'));
next.addEventListener('click', () => act('toggleDisplay', 'R1'));
display.addEventListener('click', () => act('sync', 'UI'));
jump.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!jumpPage.reportValidity()) return;
  goToPage(jumpPage.valueAsNumber - 1);
  jumpPage.value = '';
  bookSection.focus({ preventScroll: true });
});

document.addEventListener('keydown', (event) => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.target === jumpPage) return;
  const mapped = keyboardActions[event.code];
  if (!mapped) return;
  event.preventDefault();
  act(mapped.action, mapped.detail);
});

g2.onStatusChange((status) => {
  g2Status.textContent = status.mode === 'connected' ? 'Lunettes connectées' : status.mode === 'connecting' ? 'Connexion aux lunettes…' : 'Lunettes indisponibles';
});
g2.onGlassesAction(() => { void g2.requestExit(); });
void g2.init(payload());

function connectController() {
  return startNativeControllerLoop(act, (enabled) => {
    nativeReady = enabled === true;
    controllerStatus.textContent = enabled === null
      ? 'Bridge Android injoignable'
      : enabled ? 'Manette prête' : 'Accessibilité du bridge désactivée';
  });
}

let controller = connectController();
window.addEventListener('pagehide', () => controller.stop());
window.addEventListener('pageshow', (event) => {
  if (event.persisted) controller = connectController();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) controller.reconnect();
});
window.addEventListener('focus', () => {
  if (!nativeReady) controller.reconnect();
});

void (async () => {
  try {
    db = await openLibrary();
    const saved = await loadReading(db);
    if (saved.book?.pages.length) {
      book = saved.book;
      page = Math.max(0, Math.min(saved.page, book.pages.length - 1));
      notice.textContent = '';
    }
    file.disabled = false;
  } catch {
    notice.textContent = 'Le stockage local est indisponible. Rouvre le lecteur dans Even Realities.';
  }
  render();
})();
