const ANDROID_BRIDGE_BASE = 'http://127.0.0.1:8765';

export class CardAudioPlayer {
  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private htmlAudio: HTMLAudioElement;
  private enabled = true;
  private unlocked = false;
  private queue: string[] = [];
  private playGen = 0;
  private usedNativeBridge = false;
  private statusListeners = new Set<(info: string) => void>();

  constructor() {
    this.htmlAudio = new Audio();
    this.htmlAudio.preload = 'auto';
    this.htmlAudio.addEventListener('ended', () => {
      void this.playNext(this.playGen);
    });
    this.htmlAudio.addEventListener('error', () => {
      this.emitStatus('Erreur lecture audio');
      void this.playNext(this.playGen);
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

  private ensureAudioContext(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.audioCtx = new Ctor();
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Unlock Web Audio API + HTMLAudioElement playback inside mobile WebViews
   * (Android / Even App) on the user's first tap or keypress.
   */
  unlock(): void {
    const ctx = this.ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    if (this.unlocked) return;
    this.unlocked = true;

    if (ctx) {
      try {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // Ignore silent buffer unlock error
      }
    }

    try {
      this.htmlAudio.src =
        'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
      this.htmlAudio.volume = 0;
      const p = this.htmlAudio.play();
      if (p) {
        p.then(() => {
          this.htmlAudio.pause();
          this.htmlAudio.currentTime = 0;
          this.htmlAudio.volume = 1;
        }).catch(() => {
          this.htmlAudio.volume = 1;
        });
      } else {
        this.htmlAudio.volume = 1;
      }
    } catch {
      this.htmlAudio.volume = 1;
    }
  }

  playTestBeep(): void {
    this.unlock();
    const ctx = this.ensureAudioContext();
    if (!ctx) {
      this.emitStatus('WebAudio indisponible');
      return;
    }
    try {
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 440;
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.19);
      this.emitStatus('Bip test envoyé');
    } catch (err) {
      this.emitStatus(`Erreur bip: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  stop(): void {
    this.playGen += 1;
    this.queue = [];
    if (this.usedNativeBridge) {
      this.usedNativeBridge = false;
      void fetch(`${ANDROID_BRIDGE_BASE}/api/local-anki/stop`, { method: 'POST' }).catch(() => {});
    }
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
      } catch {
        // Ignore stop errors
      }
      this.activeSource = null;
    }
    try {
      this.htmlAudio.pause();
      this.htmlAudio.currentTime = 0;
    } catch {
      // Ignore pause errors
    }
  }

  playQueue(urls: string[] | undefined): void {
    if (!this.enabled || !urls || urls.length === 0) return;
    this.stop();
    const gen = this.playGen;
    this.queue = [...urls];
    void this.playNext(gen);
  }

  private extractMediaFilename(url: string): string | null {
    const marker = '/api/local-anki/media/';
    const idx = url.indexOf(marker);
    if (idx < 0) return null;
    const raw = url.slice(idx + marker.length).split('?')[0];
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  private async tryNativeBridgePlay(url: string): Promise<boolean> {
    const filename = this.extractMediaFilename(url);
    const fullUrl = url.startsWith('/') ? `${window.location.origin}${url}` : url;
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 700);
      try {
        const res = await fetch(`${ANDROID_BRIDGE_BASE}/api/local-anki/play`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename, url: fullUrl }),
          signal: controller.signal,
        });
        if (!res.ok) return false;
        const data = (await res.json()) as { ok?: boolean };
        return Boolean(data.ok);
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }

  private async playNext(gen: number): Promise<void> {
    if (gen !== this.playGen) return;
    const nextUrl = this.queue.shift();
    if (!nextUrl) return;

    // 1. Try native Android MediaPlayer via Even G2 Anki Bridge (zero WebView autoplay block!)
    const nativeOk = await this.tryNativeBridgePlay(nextUrl);
    if (gen !== this.playGen) return;
    if (nativeOk) {
      this.usedNativeBridge = true;
      this.emitStatus('Audio natif Android 🔊');
      return;
    }

    // 2. Fallback to Web Audio API (desktop simulator / browser)
    const ctx = this.ensureAudioContext();
    if (ctx) {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const res = await fetch(nextUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const buf = await res.arrayBuffer();
        if (gen !== this.playGen) return;
        const audioBuffer = await ctx.decodeAudioData(buf);
        if (gen !== this.playGen) return;

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);
        source.onended = () => {
          if (this.activeSource === source) {
            this.activeSource = null;
          }
          void this.playNext(gen);
        };
        this.activeSource = source;
        source.start(0);
        this.emitStatus('Lecture audio (WebAudio)…');
        return;
      } catch {
        // Fall back to HTMLAudioElement if WebAudio fetch/decode fails
      }
    }

    if (gen !== this.playGen) return;
    try {
      this.htmlAudio.volume = 1;
      this.htmlAudio.src = nextUrl;
      const playPromise = this.htmlAudio.play();
      this.emitStatus('Lecture audio…');
      if (playPromise) {
        playPromise.catch((err) => {
          if (err && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
            this.emitStatus('Touchez l’écran une fois pour activer le son');
            return;
          }
          this.emitStatus(`Audio bloqué: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    } catch {
      // Ignore playback failures
    }
  }
}
