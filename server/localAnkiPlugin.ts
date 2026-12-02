import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Plugin } from 'vite';

interface LocalAnkiDeckSummary {
  id: string;
  name: string;
  totalCards: number;
  dueCards: number;
  newCards: number;
  learnCards: number;
  reviewCards: number;
}

interface LocalAnkiCard {
  id: string;
  deckId: string;
  front: string;
  back: string;
  frontAudio?: string[];
  backAudio?: string[];
  frontImages?: string[];
  backImages?: string[];
  imageOcclusion?: LocalImageOcclusion;
  frontItalic?: boolean;
  backItalic?: boolean;
  isItalic?: boolean;
  noteId?: number;
  cardOrd?: number;
  reps: number;
  intervalDays: number;
  ease: number;
  lapses: number;
  dueAt: number;
}

const SOUND_TAG_RE = /\[sound:([^\]]+)\]/gi;

function extractSounds(raw: string): string[] {
  const urls: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(SOUND_TAG_RE.source, 'gi');
  while ((match = re.exec(raw)) !== null) {
    const filename = match[1]?.trim();
    if (filename) {
      urls.push(`/api/local-anki/media/${encodeURIComponent(filename)}`);
    }
  }
  return urls;
}

function hasItalicMarkup(raw: string): boolean {
  return /<(i|em)\b|font-style\s*:\s*italic/i.test(raw);
}

const MIME_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const IO_CLOZE_RE = /\{\{c(\d+)::image-occlusion:(rect|ellipse|poly):([^}]+)\}\}/gi;

interface LocalImageOcclusion {
  activeOrd: number;
  shapes: Array<{
    ord: number;
    shape: 'rect' | 'ellipse' | 'poly';
    left: number;
    top: number;
    width: number;
    height: number;
    hideAll: boolean;
  }>;
}

function parseImageOcclusion(fields: string[], cardOrd: number): LocalImageOcclusion | undefined {
  const occField = fields[0] ?? '';
  if (!/image-occlusion:/i.test(occField)) return undefined;
  const imgField = fields[1] ?? '';
  if (extractImages(imgField).length === 0) return undefined;

  const shapes: LocalImageOcclusion['shapes'] = [];
  const re = new RegExp(IO_CLOZE_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(occField)) !== null) {
    const ord = Number(m[1]);
    const shape = m[2].toLowerCase() as 'rect' | 'ellipse' | 'poly';
    const kv: Record<string, string> = {};
    for (const token of m[3].split(':')) {
      const eq = token.indexOf('=');
      if (eq > 0) kv[token.slice(0, eq).trim().toLowerCase()] = token.slice(eq + 1).trim();
    }
    const left = Number(kv.left);
    const top = Number(kv.top);
    const width = Number(kv.width);
    const height = Number(kv.height);
    if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) {
      continue;
    }
    shapes.push({
      ord,
      shape,
      left,
      top,
      width,
      height,
      hideAll: kv.oi === undefined ? true : Number(kv.oi) !== 0,
    });
  }
  return shapes.length > 0 ? { activeOrd: cardOrd + 1, shapes } : undefined;
}

const IMG_TAG_RE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;

function extractImages(raw: string): string[] {
  const urls: string[] = [];
  const re = new RegExp(IMG_TAG_RE.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const src = (match[1] || match[2] || match[3] || '').trim();
    if (!src || /^data:/i.test(src)) continue;
    if (/^https?:\/\//i.test(src)) {
      urls.push(src);
      continue;
    }
    let name = src;
    try {
      name = decodeURIComponent(src);
    } catch {
      // keep raw
    }
    urls.push(`/api/local-anki/media/${encodeURIComponent(path.basename(name))}`);
  }
  return [...new Set(urls)];
}

const SNAPSHOT_DIR = path.join(os.tmpdir(), 'even-g2-anki-snap');
const SNAPSHOT_TTL_MS = 15_000;
let lastSnapshotAt = 0;
let cachedProfileName = '';
let cachedSnapshotPath = '';

function cleanAnkiHtml(raw: string): string {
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

function getAnkiBaseDir(): string {
  if (process.env.ANKI_DATA_DIR) {
    return process.env.ANKI_DATA_DIR;
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Anki2');
  }
  if (process.platform === 'linux') {
    return path.join(os.homedir(), '.local', 'share', 'Anki2');
  }
  return path.join(os.homedir(), 'Library', 'Application Support', 'Anki2');
}

function findLatestAnkiCollection(): { profile: string; dbPath: string } | null {
  const ankiRoot = getAnkiBaseDir();
  if (!fs.existsSync(ankiRoot)) return null;

  const entries = fs.readdirSync(ankiRoot, { withFileTypes: true });
  let best: { profile: string; dbPath: string; mtimeMs: number } | null = null;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(ankiRoot, entry.name, 'collection.anki2');
    if (!fs.existsSync(candidate)) continue;
    const stat = fs.statSync(candidate);
    if (!best || stat.mtimeMs > best.mtimeMs) {
      best = { profile: entry.name, dbPath: candidate, mtimeMs: stat.mtimeMs };
    }
  }

  return best ? { profile: best.profile, dbPath: best.dbPath } : null;
}

function getSnapshotDbPath(): { profile: string; snapshotPath: string } {
  const now = Date.now();
  if (cachedSnapshotPath && fs.existsSync(cachedSnapshotPath) && now - lastSnapshotAt < SNAPSHOT_TTL_MS) {
    return { profile: cachedProfileName, snapshotPath: cachedSnapshotPath };
  }

  const found = findLatestAnkiCollection();
  if (!found) {
    throw new Error(`Aucune collection Anki trouvée dans ${getAnkiBaseDir()}`);
  }

  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const targetDb = path.join(SNAPSHOT_DIR, 'collection.anki2');

  fs.copyFileSync(found.dbPath, targetDb);
  for (const suffix of ['-wal', '-shm']) {
    const srcSidecar = `${found.dbPath}${suffix}`;
    const dstSidecar = `${targetDb}${suffix}`;
    if (fs.existsSync(srcSidecar)) {
      fs.copyFileSync(srcSidecar, dstSidecar);
    } else if (fs.existsSync(dstSidecar)) {
      fs.rmSync(dstSidecar, { force: true });
    }
  }

  lastSnapshotAt = now;
  cachedProfileName = found.profile;
  cachedSnapshotPath = targetDb;

  return { profile: found.profile, snapshotPath: targetDb };
}

function getTodayDays(db: DatabaseSync): number {
  const row = db.prepare('SELECT crt FROM col LIMIT 1').get() as { crt?: number } | undefined;
  const crt = Number(row?.crt ?? 0);
  if (!crt) return 0;
  return Math.floor((Date.now() / 1000 - crt) / 86400);
}

function formatDeckName(rawName: unknown): string {
  return String(rawName ?? 'Anki').replace(/\u001f/g, ' :: ');
}

function queryLocalDecks(): { profile: string; decks: LocalAnkiDeckSummary[] } {
  const { profile, snapshotPath } = getSnapshotDbPath();
  const db = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const todayDays = getTodayDays(db);
    const rows = db
      .prepare(
        `SELECT
           CAST(d.id AS TEXT) AS id,
           d.name AS rawName,
           COUNT(c.id) AS totalCards,
           SUM(CASE WHEN c.queue = 0 THEN 1 ELSE 0 END) AS newCards,
           SUM(CASE WHEN c.queue IN (1, 3) THEN 1 ELSE 0 END) AS learnCards,
           SUM(CASE WHEN c.queue = 2 AND c.due <= ? THEN 1 ELSE 0 END) AS reviewCards
         FROM decks d
         JOIN cards c ON c.did = d.id
         WHERE c.queue >= 0
         GROUP BY d.id`,
      )
      .all(todayDays) as Array<{
      id: string;
      rawName: string;
      totalCards: number | bigint;
      newCards: number | bigint | null;
      learnCards: number | bigint | null;
      reviewCards: number | bigint | null;
    }>;

    const decks: LocalAnkiDeckSummary[] = rows
      .map((row) => {
        const newCards = Number(row.newCards ?? 0);
        const learnCards = Number(row.learnCards ?? 0);
        const reviewCards = Number(row.reviewCards ?? 0);
        return {
          id: String(row.id),
          name: formatDeckName(row.rawName),
          totalCards: Number(row.totalCards ?? 0),
          dueCards: newCards + learnCards + reviewCards,
          newCards,
          learnCards,
          reviewCards,
        };
      })
      .sort((a, b) => b.dueCards - a.dueCards || b.totalCards - a.totalCards);

    return { profile, decks };
  } finally {
    db.close();
  }
}

function queryLocalCards(deckId: string, limit: number): {
  deck: {
    id: string;
    name: string;
    source: 'local-anki';
    remoteDeckId: string;
    remoteNewCount: number;
    remoteLearnCount: number;
    remoteReviewCount: number;
    remoteDueCount: number;
    remoteTotalCount: number;
  };
  cards: LocalAnkiCard[];
} {
  const { snapshotPath } = getSnapshotDbPath();
  const db = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const todayDays = getTodayDays(db);
    const deckRow = db
      .prepare('SELECT CAST(id AS TEXT) AS id, name AS rawName FROM decks WHERE CAST(id AS TEXT) = ? LIMIT 1')
      .get(deckId) as { id: string; rawName: string } | undefined;

    if (!deckRow) {
      throw new Error(`Paquet introuvable (id=${deckId})`);
    }

    const countsRow = db
      .prepare(
        `SELECT
           COUNT(id) AS totalCards,
           SUM(CASE WHEN queue = 0 THEN 1 ELSE 0 END) AS newCards,
           SUM(CASE WHEN queue IN (1, 3) THEN 1 ELSE 0 END) AS learnCards,
           SUM(CASE WHEN queue = 2 AND due <= ? THEN 1 ELSE 0 END) AS reviewCards
         FROM cards
         WHERE CAST(did AS TEXT) = ? AND queue >= 0`,
      )
      .get(todayDays, deckId) as
      | {
          totalCards: number | bigint;
          newCards: number | bigint | null;
          learnCards: number | bigint | null;
          reviewCards: number | bigint | null;
        }
      | undefined;

    const newCards = Number(countsRow?.newCards ?? 0);
    const learnCards = Number(countsRow?.learnCards ?? 0);
    const reviewCards = Number(countsRow?.reviewCards ?? 0);
    const dueCards = newCards + learnCards + reviewCards;
    const totalCards = Number(countsRow?.totalCards ?? dueCards);

    const deckName = formatDeckName(deckRow.rawName);
    const localDeckId = `local-${deckRow.id}`;

    const rows = db
      .prepare(
        `SELECT
           CAST(c.id AS TEXT) AS cardId,
           c.nid AS nid,
           c.ord AS ord,
           c.reps AS reps,
           c.ivl AS ivl,
           c.factor AS factor,
           c.lapses AS lapses,
           n.flds AS flds
         FROM cards c
         JOIN notes n ON n.id = c.nid
         WHERE CAST(c.did AS TEXT) = ? AND c.queue >= 0
         ORDER BY
           CASE
             WHEN c.queue IN (1, 3) THEN 0
             WHEN c.queue = 2 AND c.due <= ? THEN 1
             WHEN c.queue = 0 THEN 2
             ELSE 3
           END,
           c.due ASC
         LIMIT ?`,
      )
      .all(deckId, todayDays, limit) as Array<{
      cardId: string;
      nid: number | bigint;
      ord: number | bigint;
      reps: number | bigint;
      ivl: number | bigint;
      factor: number | bigint;
      lapses: number | bigint;
      flds: string;
    }>;

    const cards: LocalAnkiCard[] = rows.map((row) => {
      const fields = String(row.flds ?? '').split('\u001f');
      const cardOrd = Number(row.ord ?? 0);
      const imageOcclusion = parseImageOcclusion(fields, cardOrd);
      const isReversed = !imageOcclusion && cardOrd === 1 && fields.length >= 2;
      const frontRaw = imageOcclusion
        ? (fields[2] ?? '')
        : isReversed
          ? (fields[1] ?? '')
          : (fields[0] ?? '');
      const backRaw = imageOcclusion
        ? (fields[3] ?? '')
        : isReversed
          ? (fields[0] ?? '')
          : (fields[1] ?? '') || fields.slice(1).filter(Boolean).join('\n');
      const extraRaw = imageOcclusion ? '' : fields.slice(2).join('\n');

      const frontAudio = extractSounds(frontRaw);
      const backAudio = extractSounds(backRaw);
      const extraAudio = extractSounds(extraRaw);
      if (extraAudio.length > 0 && frontAudio.length === 0 && backAudio.length === 0) {
        backAudio.push(...extraAudio);
      }

      const frontImages = imageOcclusion ? extractImages(fields[1] ?? '') : extractImages(frontRaw);
      const backImages = imageOcclusion
        ? []
        : extractImages(backRaw).filter((u) => !frontImages.includes(u));
      const front = cleanAnkiHtml(frontRaw) || (frontImages.length > 0 ? '?' : '(Recto vide)');
      const back = cleanAnkiHtml(backRaw) || (imageOcclusion ? 'Zone révélée (zoom)' : '(Verso vide)');
      const frontItalic = hasItalicMarkup(frontRaw);
      const backItalic = hasItalicMarkup(backRaw);

      const factor = Number(row.factor ?? 0);
      return {
        id: `local-${row.cardId}`,
        deckId: localDeckId,
        front,
        back,
        frontAudio: frontAudio.length > 0 ? frontAudio : undefined,
        backAudio: backAudio.length > 0 ? backAudio : undefined,
        frontItalic: frontItalic || undefined,
        backItalic: backItalic || undefined,
        frontImages: frontImages.length > 0 ? frontImages : undefined,
        backImages: backImages.length > 0 ? backImages : undefined,
        imageOcclusion,
        noteId: Number(row.nid),
        cardOrd,
        reps: Number(row.reps ?? 0),
        intervalDays: Math.max(0, Number(row.ivl ?? 0)),
        ease: factor > 0 ? Math.max(1.3, factor / 1000) : 2.5,
        lapses: Number(row.lapses ?? 0),
        dueAt: 0,
      };
    });

    return {
      deck: {
        id: localDeckId,
        name: deckName,
        source: 'local-anki',
        remoteDeckId: deckRow.id,
        remoteNewCount: newCards,
        remoteLearnCount: learnCards,
        remoteReviewCount: reviewCards,
        remoteDueCount: dueCards,
        remoteTotalCount: totalCards,
      },
      cards,
    };
  } finally {
    db.close();
  }
}

export function localAnkiPlugin(): Plugin {
  return {
    name: 'local-anki-readonly-api',
    configureServer(server) {
      server.middlewares.use('/api/debug-log', (req, res, next) => {
        if (req.method !== 'POST') {
          next();
          return;
        }
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body) as { message?: string };
            if (parsed.message) {
              console.log(`[client-debug] (${req.socket.remoteAddress ?? 'unknown'}) ${parsed.message}`);
            }
          } catch {
            // Ignore malformed debug logs
          }
          res.statusCode = 204;
          res.end();
        });
      });

      server.middlewares.use('/api/local-anki', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        const isHead = req.method === 'HEAD';

        const parsedUrl = new URL(req.url ?? '/', 'http://localhost');

        try {
          if (parsedUrl.pathname.startsWith('/media/')) {
            const rawName = decodeURIComponent(parsedUrl.pathname.slice('/media/'.length));
            const safeName = path.basename(rawName);
            if (!safeName || safeName !== rawName || rawName.includes('..')) {
              res.statusCode = 400;
              res.end('Invalid media path');
              return;
            }

            let profile = cachedProfileName;
            if (!profile) {
              const found = findLatestAnkiCollection();
              if (found) profile = found.profile;
            }
            if (!profile) {
              res.statusCode = 404;
              res.end('Collection profile not found');
              return;
            }

            const mediaPath = path.join(
              getAnkiBaseDir(),
              profile,
              'collection.media',
              safeName,
            );
            if (!fs.existsSync(mediaPath)) {
              console.log(`[local-anki] 404 media=${safeName}`);
              res.statusCode = 404;
              res.end('Media not found');
              return;
            }
            console.log(`[local-anki] ${req.method} /media/${safeName} (${req.socket.remoteAddress ?? 'unknown'})`);

            const stat = fs.statSync(mediaPath);
            const ext = path.extname(safeName).toLowerCase();
            const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
            res.setHeader('Content-Type', contentType);
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Cache-Control', 'public, max-age=3600');

            const rangeHeader = req.headers.range;
            if (rangeHeader) {
              const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader);
              if (match) {
                const start = Number(match[1]);
                const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
                if (start <= end && start < stat.size) {
                  res.statusCode = 206;
                  res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
                  res.setHeader('Content-Length', String(end - start + 1));
                  if (isHead) {
                    res.end();
                  } else {
                    fs.createReadStream(mediaPath, { start, end }).pipe(res);
                  }
                  return;
                }
              }
            }

            res.statusCode = 200;
            res.setHeader('Content-Length', String(stat.size));
            if (isHead) {
              res.end();
            } else {
              fs.createReadStream(mediaPath).pipe(res);
            }
            return;
          }

          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          if (parsedUrl.pathname === '/decks') {
            console.log(`[local-anki] GET /decks (${req.socket.remoteAddress ?? 'unknown'})`);
            const payload = queryLocalDecks();
            res.statusCode = 200;
            res.end(JSON.stringify(payload));
            return;
          }

          if (parsedUrl.pathname === '/cards') {
            const deckId = parsedUrl.searchParams.get('deckId');
            console.log(`[local-anki] GET /cards?deckId=${deckId ?? ''} (${req.socket.remoteAddress ?? 'unknown'})`);
            if (!deckId) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Paramètre deckId manquant' }));
              return;
            }
            const rawLimit = Number(parsedUrl.searchParams.get('limit') ?? '40');
            const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 100) : 40;
            const payload = queryLocalCards(deckId, limit);
            res.statusCode = 200;
            res.end(JSON.stringify(payload));
            return;
          }

          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Route Anki locale inconnue' }));
        } catch (err) {
          res.statusCode = 500;
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      });
    },
  };
}
