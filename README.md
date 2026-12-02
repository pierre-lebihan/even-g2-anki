# Even G2 Anki (`even-g2-anki`)

An **Even Hub** application (TypeScript + Vite + `@evenrealities/even_hub_sdk`) to review your **Anki** flashcards directly on **Even Realities G2** smart glasses (576 × 288 monochrome green HUD), controlled with an **8BitDo Micro** controller (Keyboard `K`-mode or Gamepad `D`/`S`-mode), a standard keyboard, or G2 temple / R1 ring gestures.

Includes a companion **Android Bridge APK** (`android-bridge/`) so you can review directly from **AnkiDroid** on your phone with offline audio — no Mac or Wi-Fi needed at the park.

---

## Features

- **576 × 288 Even G2 HUD** (`@evenrealities/even_hub_sdk`): clean 3-container layout (header, bordered card body, footer hints) with serialized BLE updates.
- **8BitDo Micro Ready**:
  - **Keyboard (`K`-mode)** with factory key support + built-in live key remapper (`localStorage`).
  - **Gamepad (`D` / `S`-mode)** via `navigator.getGamepads()` (A/B/X/Y, L1/L2/R2, Select/Start, D-Pad & axes).
  - **G2 Temple / R1 Ring**: Tap (`primary`), Double-tap (`undo`), Swipe ↑/↓ (`up`/`down`).
- **Full Review Flow**:
  - **SM-2 Spaced Repetition** with interval previews (`1m`, `10m`, `4j`, etc.).
  - **Undo / Previous Card** (`L` / `←`) separated from **Back to Decks** (`−` / Start / `Esc`).
  - **Suspend Card** (`L2` / `Suppr`) with full Undo support.
- **Anki Audio Playback (Web Audio API + HTMLAudio fallback)**: extracts `[sound:...]` tags (including reversed cards) and plays audio from `collection.media` (`GET`/`HEAD` + HTTP `Range` support) on card show/flip, plus a manual **Replay Audio** button (`R2` / `V`).
- **Bitmap Glyph Fallback (200 × 100 PNG)**: automatically renders italic, cursive, combining-diacritic (e.g. Bulgarian cursive `ƨ`, `ш̲`, `m̅`, `ŭ`), and rare Unicode cards onto an HTML5 Canvas PNG and sends them via `ImageContainerProperty` + `updateImageRawData`.
- **Standalone Park / Offline Mode (`android-bridge/`)**: Android foreground service (`http://127.0.0.1:8765`) reading AnkiDroid's `ContentProvider` (`com.ichi2.anki.flashcards`) and `collection.media` audio, and syncing reviews/suspensions back to AnkiDroid.

---

## Quick Start (Sandbox Simulator)

Requires **Node.js 22+** (uses built-in `node:sqlite` in Node 22.5+ / 24+).

1. Install dependencies:
   ```bash
   npm install
   ```

2. Start the Vite dev server (Terminal 1):
   ```bash
   npm run dev
   ```
   Available at `http://localhost:5173` (and on your LAN IP).

3. Start the official Even G2 simulator (Terminal 2):
   ```bash
   npm run sim
   ```

---

## Testing on Real Even G2 Glasses

1. Sign in once at https://hub.evenrealities.com/login with your Even account to enable Developer Mode, then **force-quit and reopen** the **Even Realities** app on your phone so **Developer Center** appears in the Even Hub tab.
2. Pair your **Even G2** glasses and make sure your phone is on the same Wi-Fi network as your computer.
3. Generate the sideload QR code:
   ```bash
   npx evenhub qr
   ```
4. Scan the QR code inside **Developer Center** in the Even app.
5. Connect your **8BitDo Micro** over Bluetooth (switch on `K` or `D`) to your phone.

---

## Controls

| Action | Deck List | Card Front (Question) | Card Back (Answer) | Keyboard / 8BitDo K-mode | Gamepad (`D`/`S`) |
| --- | --- | --- | --- | --- | --- |
| **OK / Show / Good** | Open folder / Review leaf deck | Show answer | Rate **Good** | `Space`, `Enter`, `A`, `G` | `A` |
| **Again / Parent folder** | Go up to parent folder | — | Rate **Again** | `1`, `B`, `J` | `B` |
| **Hard** | — | — | Rate **Hard** | `2`, `Y`, `I` | `Y` |
| **Good** | — | Show answer | Rate **Good** | `3` | — |
| **Easy / Review folder** | Review selected folder + subdecks | — | Rate **Easy** | `4`, `X`, `H` | `X` |
| **Up / Down** | Move cursor | Scroll ↑ / ↓ | Scroll ↑ / ↓ | `↑` / `↓`, `W` / `S`, `C` / `D` | `D-Pad ↑` / `↓` |
| **Undo (Previous card)** | Go up to parent folder | Previous card | Undo to previous card | `Backspace`, `Z`, `U`, `L`, `K` | `L1` |
| **Back to Decks** | Go up to parent folder | Return to decks | Return to decks | `Esc`, `N` | `Select (−)` |
| **Sync AnkiDroid** | Sync decks | Sync decks | Sync decks | `O`, `F5` | `Start (+)` |
| **Suspend Card** | — | Suspend card | Suspend card | `Delete`, `P`, `Q` | `L2` |
| **Replay Audio** | — | Replay front audio | Replay back audio | `V`, `T` | `R2` |

With the Android accessibility bridge, press the shoulder button **R** to hide or restore the display from any Anki screen. You can also hold **R2** for at least 0.6 seconds and release. A short press on **R2** replays audio.

The left and right D-Pad directions are ignored. A double-tap on the glasses returns to the deck menu or exits the app.

All keyboard / `K`-mode bindings can be customized live in the companion UI (*Personnaliser les touches (Mode K)*).

---

## Offline / Park Mode with Android Bridge (`android-bridge/`)

The Android Bridge APK (`Even G2 Anki Bridge`) bundles the built Even G2 web app (`dist/`) directly inside `android-bridge/app/src/main/assets/web/` and serves **both** the Even Hub web interface and the AnkiDroid API + offline audio on `http://127.0.0.1:8765` — so your phone works 100% standalone at the park with no Mac or Wi-Fi required.

### Build & Install the Android Bridge APK

1. Build the web app and copy it into the Android assets:
   ```bash
   npm run build
   rm -rf android-bridge/app/src/main/assets/web && mkdir -p android-bridge/app/src/main/assets/web && cp -R dist/. android-bridge/app/src/main/assets/web/
   ```
2. Build the APK (requires JDK 17, Gradle, Android SDK 35):
   ```bash
   gradle -p android-bridge assembleDebug
   ```
   Output: `android-bridge/app/build/outputs/apk/debug/app-debug.apk`.
3. Install on your Android phone (with **AnkiDroid** already installed):
   ```bash
   adb install -r android-bridge/app/build/outputs/apk/debug/app-debug.apk
   ```
4. Open **Even G2 Anki Bridge** on the phone:
   - Tap **1. Autoriser l'accès à AnkiDroid**
   - Verify **2. Serveur HTTP 127.0.0.1:8765 : ACTIF**
   - *(Automatic live audio)* Use **AnkiDroid `full`** (GitHub release) with `/AnkiDroid/collection.media` and grant All Files Access / folder access once if prompted.
5. Generate the standalone offline QR code and scan it in **Even Realities → Even Hub → Developer Center**:
   ```bash
   npx evenhub qr --url http://127.0.0.1:8765
   ```
   *(Alternatively, you can also package and sideload `.ehpk`: `npm run build && npx evenhub pack app.json ./dist -o even-g2-anki.ehpk`.)*

---

## Even G2 Reader

The separate Even Hub reader imports a DRM-free EPUB on the phone and keeps the latest book and reading position locally. It uses the existing Android accessibility bridge. On the 8BitDo Micro, **↑ / ↓** turn pages and the shoulder button **R** hides or restores the current page.

```bash
npm run reader:dev
npm run reader:pack
```

The package is written to `reader/even-g2-reader.ehpk`. For the locked-phone test, install the reader from Even Hub’s beta channel, open an EPUB, turn a few pages with the phone locked, then press **R** twice to resume at the same place.

## License

[MIT](LICENSE)
