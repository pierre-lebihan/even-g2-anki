import { startNativeControllerLoop } from '../anki/bridgeClient';
import { G2Bridge } from '../g2/bridge';
import type { ControllerAction, G2ViewPayload } from '../types';
import { importEpub, type Book } from './epub';
import { loadReading, openLibrary, saveReading } from './storage';
import './style.css';

const file = document.querySelector<HTMLInputElement>('#book-file')!;
const bookSection = document.querySelector<HTMLElement>('#book')!;
const title = document.querySelector<HTMLElement>('#book-title')!;
const pageLabel = document.querySelector<HTMLElement>('#book-page')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const previous = document.querySelector<HTMLButtonElement>('#previous')!;
const next = document.querySelector<HTMLButtonElement>('#next')!;
const display = document.querySelector<HTMLButtonElement>('#display')!;
const g2Status = document.querySelector<HTMLElement>('#g2-status')!;
const controllerStatus = document.querySelector<HTMLElement>('#controller-status')!;

const g2 = new G2Bridge();
const keyboardActions: Partial<Record<string, ControllerAction>> = {
  ArrowUp: 'up',
  KeyC: 'up',
  ArrowDown: 'down',
  KeyD: 'down',
  KeyM: 'toggleDisplay',
};
let db: IDBDatabase | undefined;
let book: Book | undefined;
let page = 0;
let hidden = false;
let importing = false;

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
  display.textContent = hidden ? 'Rétablir l’affichage' : 'Masquer l’affichage';
  void g2.render(payload());
}

function act(action: ControllerAction): void {
  if (!book) return;
  if (action === 'toggleDisplay') {
    hidden = !hidden;
    render();
  } else if (!hidden && !importing && (action === 'up' || action === 'down')) {
    const target = page + (action === 'up' ? -1 : 1);
    if (target < 0 || target >= book.pages.length) return;
    page = target;
    if (db) void saveReading(db, page).catch(() => {
      notice.textContent = 'La position de lecture n’a pas pu être enregistrée.';
    });
    render();
  }
}

file.disabled = true;
file.addEventListener('change', async () => {
  const selected = file.files?.[0];
  if (!selected || !db) return;
  file.disabled = importing = true;
  notice.textContent = 'Import en cours…';
  render();
  try {
    const imported = await importEpub(selected);
    await saveReading(db, 0, imported);
    book = imported;
    page = 0;
    hidden = false;
    notice.textContent = '';
  } catch (error) {
    notice.textContent = error instanceof Error ? error.message : 'Impossible d’ouvrir cet EPUB.';
  } finally {
    file.value = '';
    file.disabled = importing = false;
    render();
  }
});

previous.addEventListener('click', () => act('up'));
next.addEventListener('click', () => act('down'));
display.addEventListener('click', () => act('toggleDisplay'));

document.addEventListener('keydown', (event) => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.target === file) return;
  const action = keyboardActions[event.code];
  if (!action) return;
  event.preventDefault();
  act(action);
});

g2.onStatusChange((status) => {
  g2Status.textContent = status.mode === 'connected' ? 'Lunettes connectées' : status.mode === 'connecting' ? 'Connexion aux lunettes…' : 'Lunettes indisponibles';
});
g2.onGlassesAction(() => { void g2.requestExit(); });
void g2.init(payload());

function connectController() {
  return startNativeControllerLoop(act, (enabled) => {
    controllerStatus.textContent = enabled ? 'Manette prête' : 'Active le bridge Android';
  });
}

let disconnectController = connectController();
window.addEventListener('pagehide', () => disconnectController());
window.addEventListener('pageshow', (event) => {
  if (event.persisted) disconnectController = connectController();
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
