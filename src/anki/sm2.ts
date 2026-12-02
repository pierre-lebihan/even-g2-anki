import type { Card, Rating } from '../types';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * Compute the next SM-2 scheduling state for a card given a user rating.
 * Produces Anki-like short learning steps on first review / lapse, then day-based intervals.
 */
export function reviewCard(card: Card, rating: Rating, now: number = Date.now()): Card {
  let { reps, intervalDays, ease, lapses } = card;

  if (rating === 'again') {
    reps = 0;
    lapses += 1;
    ease = Math.max(1.3, ease - 0.2);
    // 1 minute learning step
    const nextIntervalDays = 1 / 1440;
    return {
      ...card,
      reps,
      intervalDays: nextIntervalDays,
      ease,
      lapses,
      dueAt: now + 1 * MINUTE_MS,
    };
  }

  if (reps === 0) {
    // First successful review
    if (rating === 'hard') {
      reps = 1;
      intervalDays = 6 / 1440; // 6 min
      ease = Math.max(1.3, ease - 0.15);
      return { ...card, reps, intervalDays, ease, lapses, dueAt: now + 6 * MINUTE_MS };
    }
    if (rating === 'good') {
      reps = 1;
      intervalDays = 10 / 1440; // 10 min
      return { ...card, reps, intervalDays, ease, lapses, dueAt: now + 10 * MINUTE_MS };
    }
    // easy
    reps = 2;
    intervalDays = 4;
    ease = ease + 0.15;
    return { ...card, reps, intervalDays, ease, lapses, dueAt: now + 4 * DAY_MS };
  }

  if (reps === 1) {
    reps = 2;
    if (rating === 'hard') {
      intervalDays = 1;
      ease = Math.max(1.3, ease - 0.15);
    } else if (rating === 'good') {
      intervalDays = 1;
    } else {
      intervalDays = 4;
      ease = ease + 0.15;
    }
    return { ...card, reps, intervalDays, ease, lapses, dueAt: now + intervalDays * DAY_MS };
  }

  // Graduated card (reps >= 2)
  const baseDays = Math.max(1, intervalDays);
  if (rating === 'hard') {
    intervalDays = Math.max(1, Math.round(baseDays * 1.2));
    ease = Math.max(1.3, ease - 0.15);
  } else if (rating === 'good') {
    intervalDays = Math.max(1, Math.round(baseDays * ease));
  } else {
    intervalDays = Math.max(2, Math.round(baseDays * ease * 1.3));
    ease = ease + 0.15;
  }
  reps += 1;

  return {
    ...card,
    reps,
    intervalDays,
    ease,
    lapses,
    dueAt: now + intervalDays * DAY_MS,
  };
}

function compactAnkiInterval(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^<\s*/, '<')
    .replace(/\s*(min|m|h|j|d|mo|a|y)\.?$/i, '$1')
    .trim();
}

/**
 * Format the preview interval label (in French) for a rating button on a given card.
 * Prefers exact AnkiDroid scheduler labels (`nextReviewTimes`) when available.
 */
export function formatNextInterval(card: Card, rating: Rating, now: number = Date.now()): string {
  const remote = card.nextReviewTimes?.[rating];
  if (remote && remote.trim().length > 0) {
    return compactAnkiInterval(remote);
  }
  const next = reviewCard(card, rating, now);
  const diffMs = Math.max(0, next.dueAt - now);
  const diffMin = Math.round(diffMs / MINUTE_MS);
  if (diffMin < 60) {
    return `${Math.max(1, diffMin)}m`;
  }
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h`;
  }
  const diffDays = Math.round(diffMs / DAY_MS);
  if (diffDays < 30) {
    return `${diffDays}j`;
  }
  const diffMonths = Math.round(diffDays / 30);
  if (diffMonths < 12) {
    return `${diffMonths}mo`;
  }
  const diffYears = (diffDays / 365).toFixed(1).replace('.0', '');
  return `${diffYears}a`;
}
