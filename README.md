# Even G2 Anki (`even-g2-anki`)

An **Even Hub** application (TypeScript + Vite + `@evenrealities/even_hub_sdk`) to review your **Anki** flashcards directly on **Even Realities G2** smart glasses (576 × 288 monochrome green HUD), controlled with an **8BitDo Micro** controller (Keyboard `K`-mode or Gamepad `D`/`S`-mode), a standard keyboard, or G2 temple / R1 ring gestures.

---

## Features

- **576 × 288 Even G2 HUD** (`@evenrealities/even_hub_sdk`): clean 3-container layout (header, bordered card body, footer hints) with serialized BLE updates.
- **8BitDo Micro Ready**:
  - **Keyboard (`K`-mode)** with factory key support + built-in live key remapper (`localStorage`).
  - **Gamepad (`D` / `S`-mode)** via `navigator.getGamepads()` (A/B/X/Y, L1/R1/L2/R2, Select/Start, D-Pad & axes).
  - **G2 Temple / R1 Ring**: Tap (`primary`), Double-tap (`undo`), Swipe ↑/↓ (`up`/`down`).
- **Full Review Flow**:
  - **SM-2 Spaced Repetition** with interval previews (`1m`, `10m`, `4j`, etc.).
  - **Undo / Previous Card** (`undo`) separated from **Back to Decks** (`decks`).
  - **Suspend Card** (`suspend`) with full Undo support.
- **Anki Audio Playback**: extracts `[sound:...]` tags (including reversed cards) and streams audio from Anki's `collection.media` folder (`GET`/`HEAD` + HTTP `Range` support) to your phone/earbuds on card show/flip, plus a manual **Replay Audio** button.
- **Bitmap Glyph Fallback (200 × 100 PNG)**: automatically renders italic, cursive, combining-diacritic (e.g. Bulgarian cursive `ƨ`, `ш̲`, `m̅`, `ŭ`), and rare Unicode cards onto an HTML5 Canvas PNG and sends them via `ImageContainerProperty` + `updateImageRawData`.
- **Works With or Without Glasses**:
  - Official **EvenHub Simulator** (`@evenrealities/evenhub-simulator`).
  - Built-in browser 576 × 288 HUD mirror & clickable virtual 8BitDo Micro pad.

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
| **OK / Show / Good** | Open deck | Show answer | Rate **Good** | `Space`, `Enter`, `→`, `A`, `F`, `G` | `A`, `D-Pad →` |
| **Again** | — | — | Rate **Again** | `1`, `B`, `J` | `B` |
| **Hard** | — | — | Rate **Hard** | `2`, `X`, `H` | `X` |
| **Good** | — | Show answer | Rate **Good** | `3`, `Y`, `I` | `R1` |
| **Easy** | — | — | Rate **Easy** | `4`, `R`, `M` | `Y` |
| **Up / Down** | Move cursor | — | — | `↑` / `↓`, `W` / `S`, `C` / `D` | `D-Pad ↑` / `↓` |
| **Undo (Previous card)** | — | Previous card | Undo to previous card | `Backspace`, `←`, `Z`, `U`, `L`, `E` | `L1`, `D-Pad ←` |
| **Back to Decks** | — | Return to decks | Return to decks | `Esc`, `O`, `N`, `K` | `Select`, `Start` |
| **Suspend Card** | — | Suspend card | Suspend card | `Delete`, `P`, `Q` | `L2` |
| **Replay Audio** | — | Replay front audio | Replay back audio | `V`, `T` | `R2` |

All keyboard / `K`-mode bindings can be customized live in the companion UI (*Attribuer* → press any button on your 8BitDo Micro).

---

## Connecting Your Anki Decks

1. **Local Anki Desktop Bridge (Automatic in `npm run dev`)**:
   - Reads a temporary snapshot of your Anki `collection.anki2` and `collection.media` **read-only** (never locks Anki Desktop).
   - Auto-detects standard Anki data directories on macOS (`~/Library/Application Support/Anki2`), Linux (`~/.local/share/Anki2`), and Windows (`%APPDATA%/Anki2`), or override via `ANKI_DATA_DIR=/path/to/Anki2`.
2. **Import `.txt` / `.tsv` Export**:
   - In Anki Desktop or AnkiDroid: *Export → Notes in Plain Text (.txt)*, then upload in the companion UI.
3. **AnkiConnect (`http://127.0.0.1:8765`)**:
   - Works with the AnkiConnect add-on (remember to allow your dev origin in `webCorsOriginList`) or any Android localhost AnkiConnect-compatible bridge.

---

## Using Outside Home Wi-Fi (On the Go / Offline)

When running via `npm run dev` + `evenhub qr`, the phone WebView loads the app and audio files from your computer over Wi-Fi:
- **Quick remote access anywhere (0 code changes)**: run **Tailscale** on both your computer and phone and generate the QR code with your computer's Tailscale IP (`npx evenhub qr --url http://<TAILSCALE_IP>:5173`).
- **Fully standalone without a computer**: package the production build into an `.ehpk` (`npm run build && npx evenhub pack app.json ./dist -o even-g2-anki.ehpk`) and distribute via Even Hub beta channel (`evenhub upload` / `evenhub promote --to beta`). Imported `.txt`/`.tsv` decks work offline, and AnkiDroid on Android can be paired with a local HTTP bridge on `127.0.0.1:8765`.

---

## License

[MIT](LICENSE)
