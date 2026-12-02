import type { Card, Deck } from '../types';

function makeCard(id: string, deckId: string, front: string, back: string): Card {
  return {
    id,
    deckId,
    front,
    back,
    reps: 0,
    intervalDays: 0,
    ease: 2.5,
    lapses: 0,
    dueAt: 0,
  };
}

export const DEMO_DECKS: Deck[] = [
  { id: 'demo-jp', name: 'Japonais — JLPT N5', source: 'demo' },
  { id: 'demo-tech', name: 'Culture Tech & Dev', source: 'demo' },
  { id: 'demo-en', name: 'Anglais — Expressions', source: 'demo' },
];

export const DEMO_CARDS: Card[] = [
  // Japonais — JLPT N5
  makeCard('jp-1', 'demo-jp', '食べる (たべる)\ntaberu', 'Manger (verbe ichidan)'),
  makeCard('jp-2', 'demo-jp', '電車 (でんしゃ)\ndensha', 'Train (électrique)'),
  makeCard('jp-3', 'demo-jp', '図書館 (としょかん)\ntoshokan', 'Bibliothèque'),
  makeCard('jp-4', 'demo-jp', '大丈夫 (だいじょうぶ)\ndaijōbu', 'Ça va / Pas de problème'),
  makeCard('jp-5', 'demo-jp', '昨日 (きのう)\nkinō', 'Hier'),
  makeCard('jp-6', 'demo-jp', '静か (しずか)\nshizuka', 'Calme / Silencieux (adjectif en -na)'),
  makeCard('jp-7', 'demo-jp', '約束 (やくそく)\nyakusoku', 'Promesse / Rendez-vous'),

  // Culture Tech & Dev
  makeCard('tech-1', 'demo-tech', 'Algorithme SM-2\n(SuperMemo 2)', 'Calcul d\'intervalle de répétition espacée selon la facilité (EF) et les répétitions.'),
  makeCard('tech-2', 'demo-tech', 'Even Realities G2\nRésolution d\'affichage', '576 × 288 px micro-LED monochrome vert (16 niveaux / 0..4 luminosité texte).'),
  makeCard('tech-3', 'demo-tech', 'HID Keyboard vs Gamepad\n(8BitDo Micro)', 'Mode K = clavier Bluetooth natif (keycodes) ; Mode D/S = manette via Gamepad API.'),
  makeCard('tech-4', 'demo-tech', 'HTTP 429\nToo Many Requests', 'Limite de débit atteinte (rate limit). Utiliser Retry-After ou backoff exponentiel.'),
  makeCard('tech-5', 'demo-tech', 'BLE GATT\nMTU par défaut', '23 octets (20 octets de payload utile) avant négociation MTU.'),
  makeCard('tech-6', 'demo-tech', 'CAP Theorem', 'Consistency, Availability, Partition tolerance : en cas de partition réseau, choisir C ou A.'),

  // Anglais — Expressions
  makeCard('en-1', 'demo-en', 'To hit the ground running', 'Démarrer sur les chapeaux de roues / être immédiatement opérationnel.'),
  makeCard('en-2', 'demo-en', 'In a nutshell', 'En résumé / En un mot.'),
  makeCard('en-3', 'demo-en', 'To cut corners', 'Faire des économies de bouts de chandelle / bâcler pour aller vite.'),
  makeCard('en-4', 'demo-en', 'A blessing in disguise', 'Un mal pour un bien.'),
  makeCard('en-5', 'demo-en', 'To wrap one\'s head around', 'Arriver à comprendre / assimiler quelque chose de complexe.'),
  makeCard('en-6', 'demo-en', 'On the same page', 'Sur la même longueur d\'onde / d\'accord sur les mêmes bases.'),
];
