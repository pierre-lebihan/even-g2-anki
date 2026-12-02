export class CardAudioPlayer {
  private audio: HTMLAudioElement;
  private enabled = true;
  private unlocked = false;
  private queue: string[] = [];
  private statusListeners = new Set<(info: string) => void>();

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.addEventListener('ended', () => {
      this.playNext();
    });
    this.audio.addEventListener('error', () => {
      this.emitStatus('Erreur lecture audio');
      this.playNext();
    });
  }

  onStatusChange(listener: (info: string) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private emitStatus(info: string): void {
    for (const listener of this.statusListeners) {
      listener(info);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.stop();
    }
  }

  /**
   * Unlock HTMLAudioElement playback inside mobile WebViews (Android/Even App)
   * on the user's first tap or keypress.
   */
  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    try {
      // Silent tiny WAV data URI to unlock WebView autoplay policy
      this.audio.src =
        'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
      this.audio.volume = 0;
      const p = this.audio.play();
      if (p) {
        p.then(() => {
          this.audio.pause();
          this.audio.currentTime = 0;
          this.audio.volume = 1;
        }).catch(() => {
          this.audio.volume = 1;
        });
      } else {
        this.audio.volume = 1;
      }
    } catch {
      this.audio.volume = 1;
    }
  }

  stop(): void {
    this.queue = [];
    try {
      this.audio.pause();
      this.audio.currentTime = 0;
    } catch {
      // Ignore pause errors
    }
  }

  playQueue(urls: string[] | undefined): void {
    if (!this.enabled || !urls || urls.length === 0) return;
    this.stop();
    this.queue = [...urls];
    this.playNext();
  }

  private playNext(): void {
    const nextUrl = this.queue.shift();
    if (!nextUrl) return;
    try {
      this.audio.volume = 1;
      this.audio.src = nextUrl;
      const playPromise = this.audio.play();
      this.emitStatus('Lecture audio…');
      if (playPromise) {
        playPromise.catch((err) => {
          if (err && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
            this.emitStatus('Appuyez sur une touche pour activer le son');
            return;
          }
          this.emitStatus('Audio indisponible');
        });
      }
    } catch {
      // Ignore playback failures
    }
  }
}
