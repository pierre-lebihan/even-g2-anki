import type { ControllerAction, KeyBindings } from '../types';

const KEYBINDINGS_STORAGE_KEY = 'even-g2-anki:keybindings:v4';

export const DEFAULT_KEY_BINDINGS: KeyBindings = {
  primary: ['Space', 'Enter', 'ArrowRight', 'KeyA', 'KeyF', 'KeyG'],
  again: ['Digit1', 'KeyB', 'KeyJ'],
  hard: ['Digit2', 'KeyY', 'KeyI'],
  good: ['Digit3'],
  easy: ['Digit4', 'KeyX', 'KeyH'],
  up: ['ArrowUp', 'KeyW', 'KeyC'],
  down: ['ArrowDown', 'KeyS', 'KeyD'],
  undo: ['Backspace', 'ArrowLeft', 'KeyZ', 'KeyU', 'KeyL', 'KeyE', 'KeyK'],
  decks: ['Escape', 'KeyO', 'KeyN'],
  suspend: ['Delete', 'KeyP', 'KeyQ'],
  replayAudio: ['KeyV', 'KeyT'],
};

export const ACTION_LABELS: Record<ControllerAction, string> = {
  primary: 'OK / Réponse / Bien (A)',
  again: 'À revoir (B / 1)',
  hard: 'Difficile (Y / 2)',
  good: 'Bien (3)',
  easy: 'Facile (X / 4)',
  up: 'Monter (↑)',
  down: 'Descendre (↓)',
  undo: 'Carte précédente / Annuler (L / ←)',
  decks: 'Retour aux paquets (− / Start)',
  suspend: 'Suspendre la carte (L2 / Suppr)',
  replayAudio: 'Rejouer le son (R2 / V)',
};

export type InputSource = 'keyboard' | 'gamepad' | 'virtual' | 'glasses' | 'native';

export interface InputEvent {
  action: ControllerAction;
  source: InputSource;
  detail?: string;
}

export interface ControllerState {
  bindings: KeyBindings;
  capturingAction: ControllerAction | null;
  gamepadName: string | null;
  lastEvent: InputEvent | null;
}

const GAMEPAD_BUTTON_MAP: Array<[number, ControllerAction, string]> = [
  [0, 'primary', 'A'],
  [1, 'again', 'B'],
  [2, 'easy', 'X'],
  [3, 'hard', 'Y'],
  [4, 'undo', 'L1'],
  [6, 'suspend', 'L2'],
  [7, 'replayAudio', 'R2'],
  [8, 'decks', 'Select'],
  [9, 'decks', 'Start'],
  [12, 'up', 'D-Pad ↑'],
  [13, 'down', 'D-Pad ↓'],
  [14, 'undo', 'D-Pad ←'],
  [15, 'primary', 'D-Pad →'],
];

function cloneDefaultBindings(): KeyBindings {
  return {
    primary: [...DEFAULT_KEY_BINDINGS.primary],
    again: [...DEFAULT_KEY_BINDINGS.again],
    hard: [...DEFAULT_KEY_BINDINGS.hard],
    good: [...DEFAULT_KEY_BINDINGS.good],
    easy: [...DEFAULT_KEY_BINDINGS.easy],
    up: [...DEFAULT_KEY_BINDINGS.up],
    down: [...DEFAULT_KEY_BINDINGS.down],
    undo: [...DEFAULT_KEY_BINDINGS.undo],
    decks: [...DEFAULT_KEY_BINDINGS.decks],
    suspend: [...DEFAULT_KEY_BINDINGS.suspend],
    replayAudio: [...DEFAULT_KEY_BINDINGS.replayAudio],
  };
}

export function formatKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'Space') return 'Espace';
  if (code === 'ArrowUp') return '↑';
  if (code === 'ArrowDown') return '↓';
  if (code === 'ArrowLeft') return '←';
  if (code === 'ArrowRight') return '→';
  if (code === 'Backspace') return 'Retour';
  if (code === 'Escape') return 'Échap';
  if (code === 'Delete') return 'Suppr';
  return code;
}

export class InputController {
  private bindings: KeyBindings = cloneDefaultBindings();
  private capturingAction: ControllerAction | null = null;
  private gamepadName: string | null = null;
  private lastEvent: InputEvent | null = null;
  private prevGamepadButtons = new Map<number, boolean[]>();
  private prevAxisUp = false;
  private prevAxisDown = false;
  private prevAxisLeft = false;
  private prevAxisRight = false;
  private rafId: number | null = null;

  private actionListeners = new Set<(event: InputEvent) => void>();
  private stateListeners = new Set<(state: ControllerState) => void>();
  private rawKeyListeners = new Set<(info: string) => void>();

  constructor() {
    this.loadBindings();
  }

  private handleWindowFocus = (): void => {
    this.focusDocument();
  };

  focusDocument(): void {
    try {
      window.focus();
      const app = document.getElementById('app');
      if (app) {
        if (!app.hasAttribute('tabindex')) {
          app.setAttribute('tabindex', '0');
        }
        app.focus({ preventScroll: true });
      }
    } catch {
      // Ignore focus errors in restricted WebViews
    }
  }

  start(): void {
    window.addEventListener('keydown', this.handleKeyDown, { capture: true });
    window.addEventListener('load', this.handleWindowFocus);
    window.addEventListener('pageshow', this.handleWindowFocus);
    window.addEventListener('gamepadconnected', this.handleGamepadChange);
    window.addEventListener('gamepaddisconnected', this.handleGamepadChange);
    this.focusDocument();
    this.refreshConnectedGamepad();
    this.pollGamepads();
  }

  stop(): void {
    window.removeEventListener('keydown', this.handleKeyDown, { capture: true });
    window.removeEventListener('load', this.handleWindowFocus);
    window.removeEventListener('pageshow', this.handleWindowFocus);
    window.removeEventListener('gamepadconnected', this.handleGamepadChange);
    window.removeEventListener('gamepaddisconnected', this.handleGamepadChange);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  onAction(listener: (event: InputEvent) => void): () => void {
    this.actionListeners.add(listener);
    return () => this.actionListeners.delete(listener);
  }

  onStateChange(listener: (state: ControllerState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => this.stateListeners.delete(listener);
  }

  onRawKey(listener: (info: string) => void): () => void {
    this.rawKeyListeners.add(listener);
    return () => this.rawKeyListeners.delete(listener);
  }

  getState(): ControllerState {
    return {
      bindings: this.bindings,
      capturingAction: this.capturingAction,
      gamepadName: this.gamepadName,
      lastEvent: this.lastEvent,
    };
  }

  startCapture(action: ControllerAction): void {
    this.capturingAction = this.capturingAction === action ? null : action;
    this.emitState();
  }

  cancelCapture(): void {
    if (this.capturingAction !== null) {
      this.capturingAction = null;
      this.emitState();
    }
  }

  resetBindings(): void {
    this.bindings = cloneDefaultBindings();
    this.capturingAction = null;
    this.saveBindings();
    this.emitState();
  }

  triggerVirtual(action: ControllerAction, detail?: string): void {
    this.dispatch({ action, source: 'virtual', detail });
  }

  triggerFromGlasses(action: ControllerAction, detail?: string): void {
    this.dispatch({ action, source: 'glasses', detail });
  }

  triggerNative(action: ControllerAction, detail?: string): void {
    this.dispatch({ action, source: 'native', detail });
  }

  private dispatch(event: InputEvent): void {
    this.lastEvent = event;
    for (const listener of this.actionListeners) {
      listener(event);
    }
    this.emitState();
  }

  private emitState(): void {
    const state = this.getState();
    for (const listener of this.stateListeners) {
      listener(state);
    }
  }

  private loadBindings(): void {
    try {
      const raw = localStorage.getItem(KEYBINDINGS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<KeyBindings>;
      const defaults = cloneDefaultBindings();
      for (const action of Object.keys(defaults) as ControllerAction[]) {
        if (Array.isArray(parsed[action]) && parsed[action]!.length > 0) {
          defaults[action] = parsed[action]!.filter((k): k is string => typeof k === 'string');
        }
      }
      this.bindings = defaults;
    } catch {
      this.bindings = cloneDefaultBindings();
    }
  }

  private saveBindings(): void {
    try {
      localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(this.bindings));
    } catch {
      // Ignore storage errors
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (this.capturingAction) {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === 'Escape') {
        this.capturingAction = null;
        this.emitState();
        return;
      }

      const targetAction = this.capturingAction;
      for (const action of Object.keys(this.bindings) as ControllerAction[]) {
        this.bindings[action] = this.bindings[action].filter((code) => code !== e.code);
      }
      this.bindings[targetAction] = [e.code, ...this.bindings[targetAction]].slice(0, 8);
      this.capturingAction = null;
      this.saveBindings();
      this.emitState();
      return;
    }

    const active = document.activeElement;
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLSelectElement ||
      (active instanceof HTMLElement && active.isContentEditable)
    ) {
      return;
    }

    if (e.repeat) return;

    for (const action of Object.keys(this.bindings) as ControllerAction[]) {
      if (this.bindings[action].includes(e.code)) {
        e.preventDefault();
        this.dispatch({
          action,
          source: 'keyboard',
          detail: formatKeyCode(e.code),
        });
        return;
      }
    }

    const rawInfo = `8BitDo / Clavier : ${e.code} ("${e.key}") — non mappé`;
    for (const listener of this.rawKeyListeners) {
      listener(rawInfo);
    }
  };

  private handleGamepadChange = (): void => {
    this.refreshConnectedGamepad();
    this.emitState();
  };

  private refreshConnectedGamepad(): void {
    if (typeof navigator.getGamepads !== 'function') {
      this.gamepadName = null;
      return;
    }
    const pads = navigator.getGamepads();
    const first = Array.from(pads).find((gp): gp is Gamepad => Boolean(gp && gp.connected));
    this.gamepadName = first ? first.id : null;
  }

  private pollGamepads = (): void => {
    if (typeof navigator.getGamepads === 'function') {
      const pads = navigator.getGamepads();
      let activePad: Gamepad | null = null;

      for (const pad of pads) {
        if (!pad || !pad.connected) continue;
        if (!activePad) activePad = pad;

        const prev = this.prevGamepadButtons.get(pad.index) ?? [];
        const current = pad.buttons.map((b) => b.pressed);

        for (const [btnIndex, action, label] of GAMEPAD_BUTTON_MAP) {
          if (current[btnIndex] && !prev[btnIndex]) {
            this.dispatch({
              action,
              source: 'gamepad',
              detail: `${label} (${pad.id.slice(0, 18)})`,
            });
          }
        }

        const axX = pad.axes[0] ?? 0;
        const axY = pad.axes[1] ?? 0;
        const upNow = axY < -0.65;
        const downNow = axY > 0.65;
        const leftNow = axX < -0.65;
        const rightNow = axX > 0.65;

        if (upNow && !this.prevAxisUp) this.dispatch({ action: 'up', source: 'gamepad', detail: 'Axe ↑' });
        if (downNow && !this.prevAxisDown) this.dispatch({ action: 'down', source: 'gamepad', detail: 'Axe ↓' });
        if (leftNow && !this.prevAxisLeft) this.dispatch({ action: 'undo', source: 'gamepad', detail: 'Axe ←' });
        if (rightNow && !this.prevAxisRight) this.dispatch({ action: 'primary', source: 'gamepad', detail: 'Axe →' });

        this.prevAxisUp = upNow;
        this.prevAxisDown = downNow;
        this.prevAxisLeft = leftNow;
        this.prevAxisRight = rightNow;
        this.prevGamepadButtons.set(pad.index, current);
      }

      const detectedName = activePad ? activePad.id : null;
      if (detectedName !== this.gamepadName) {
        this.gamepadName = detectedName;
        this.emitState();
      }
    }

    this.rafId = requestAnimationFrame(this.pollGamepads);
  };
}
