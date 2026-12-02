import {
  CreateStartUpPageContainer,
  EvenAppBridge,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import type { ControllerAction, G2ViewPayload } from '../types';
import {
  G2_IMAGE_HEIGHT,
  G2_IMAGE_WIDTH,
  G2_PHOTO_HEIGHT,
  G2_PHOTO_WIDTH,
  renderImageUrlToG2Png,
  renderTextToG2Png,
} from './glyphRenderer';

export type G2ConnectionMode = 'connecting' | 'connected' | 'standalone';

export interface G2BridgeStatus {
  mode: G2ConnectionMode;
  message: string;
}

const CONTAINER_HEADER = { id: 1, name: 'anki-header' };
const CONTAINER_BODY = { id: 2, name: 'anki-body' };
const CONTAINER_FOOTER = { id: 3, name: 'anki-footer' };
const CONTAINER_IMAGE = { id: 4, name: 'anki-glyph' };

function hasNativeHostBridge(): boolean {
  const win = window as unknown as {
    flutter_inappwebview?: { callHandler?: unknown };
  };
  return Boolean(win.flutter_inappwebview && typeof win.flutter_inappwebview.callHandler === 'function');
}

function buildTextContainers(payload: G2ViewPayload): TextContainerProperty[] {
  return [
    new TextContainerProperty({
      xPosition: 16,
      yPosition: 8,
      width: 544,
      height: 34,
      containerID: CONTAINER_HEADER.id,
      containerName: CONTAINER_HEADER.name,
      content: payload.header,
      textColor: 2,
      isEventCapture: 0,
    }),
    new TextContainerProperty({
      xPosition: 16,
      yPosition: 46,
      width: 544,
      height: 194,
      borderWidth: 1,
      borderColor: 2,
      borderRadius: 6,
      paddingLength: 10,
      containerID: CONTAINER_BODY.id,
      containerName: CONTAINER_BODY.name,
      content: payload.body,
      textColor: 4,
      isEventCapture: 1,
    }),
    new TextContainerProperty({
      xPosition: 16,
      yPosition: 246,
      width: 544,
      height: 34,
      containerID: CONTAINER_FOOTER.id,
      containerName: CONTAINER_FOOTER.name,
      content: payload.footer,
      textColor: 2,
      isEventCapture: 0,
    }),
  ];
}

type LayoutMode = 'text' | 'image' | 'photo' | 'blank';

interface PageLayout {
  containerTotalNum: number;
  textObject: TextContainerProperty[];
  imageObject?: ImageContainerProperty[];
}

function buildBitmapLayout(payload: G2ViewPayload): PageLayout {
  return {
    containerTotalNum: 3,
    textObject: [
      new TextContainerProperty({
        xPosition: 16,
        yPosition: 8,
        width: 544,
        height: 34,
        containerID: CONTAINER_HEADER.id,
        containerName: CONTAINER_HEADER.name,
        content: payload.header,
        textColor: 2,
        isEventCapture: 0,
      }),
      new TextContainerProperty({
        xPosition: 16,
        yPosition: 246,
        width: 544,
        height: 34,
        containerID: CONTAINER_FOOTER.id,
        containerName: CONTAINER_FOOTER.name,
        content: payload.footer,
        textColor: 2,
        isEventCapture: 1,
      }),
    ],
    imageObject: [
      new ImageContainerProperty({
        xPosition: Math.round((576 - G2_IMAGE_WIDTH) / 2),
        yPosition: 94,
        width: G2_IMAGE_WIDTH,
        height: G2_IMAGE_HEIGHT,
        containerID: CONTAINER_IMAGE.id,
        containerName: CONTAINER_IMAGE.name,
      }),
    ],
  };
}

/** Card picture (flag/map) on the left, caption text on the right. */
function buildPhotoLayout(payload: G2ViewPayload): PageLayout {
  return {
    containerTotalNum: 4,
    textObject: [
      new TextContainerProperty({
        xPosition: 16,
        yPosition: 8,
        width: 544,
        height: 34,
        containerID: CONTAINER_HEADER.id,
        containerName: CONTAINER_HEADER.name,
        content: payload.header,
        textColor: 2,
        isEventCapture: 0,
      }),
      new TextContainerProperty({
        xPosition: 16 + G2_PHOTO_WIDTH + 8,
        yPosition: 46,
        width: 576 - 16 - (16 + G2_PHOTO_WIDTH + 8),
        height: 194,
        borderWidth: 1,
        borderColor: 2,
        borderRadius: 6,
        paddingLength: 8,
        containerID: CONTAINER_BODY.id,
        containerName: CONTAINER_BODY.name,
        content: payload.imageCaption ?? payload.body,
        textColor: 4,
        isEventCapture: 1,
      }),
      new TextContainerProperty({
        xPosition: 16,
        yPosition: 246,
        width: 544,
        height: 34,
        containerID: CONTAINER_FOOTER.id,
        containerName: CONTAINER_FOOTER.name,
        content: payload.footer,
        textColor: 2,
        isEventCapture: 0,
      }),
    ],
    imageObject: [
      new ImageContainerProperty({
        xPosition: 16,
        yPosition: 46 + Math.round((194 - G2_PHOTO_HEIGHT) / 2),
        width: G2_PHOTO_WIDTH,
        height: G2_PHOTO_HEIGHT,
        containerID: CONTAINER_IMAGE.id,
        containerName: CONTAINER_IMAGE.name,
      }),
    ],
  };
}

/** Display sleeping: a single empty, borderless container (black = transparent on G2). */
function buildBlankLayout(): PageLayout {
  return {
    containerTotalNum: 1,
    textObject: [
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 0,
        width: 576,
        height: 288,
        containerID: CONTAINER_BODY.id,
        containerName: CONTAINER_BODY.name,
        content: ' ',
        textColor: 0,
        isEventCapture: 1,
      }),
    ],
  };
}

function buildTextLayout(payload: G2ViewPayload): PageLayout {
  return { containerTotalNum: 3, textObject: buildTextContainers(payload) };
}

function layoutModeFor(payload: G2ViewPayload): LayoutMode {
  if (payload.blank) return 'blank';
  if (payload.imageUrl) return 'photo';
  if (payload.useBitmap && payload.bitmapText) return 'image';
  return 'text';
}

function buildLayout(mode: LayoutMode, payload: G2ViewPayload): PageLayout {
  switch (mode) {
    case 'blank':
      return buildBlankLayout();
    case 'photo':
      return buildPhotoLayout(payload);
    case 'image':
      return buildBitmapLayout(payload);
    default:
      return buildTextLayout(payload);
  }
}

function loadingHeaderFor(header: string): string {
  const short = header.length > 26 ? `${header.slice(0, 25).trimEnd()}…` : header;
  return short ? `Chargement…  •  ${short}` : 'Chargement…';
}

export class G2Bridge {
  private bridge: EvenAppBridge | null = null;
  private startupCreated = false;
  private currentLayoutMode: LayoutMode = 'text';
  private lastPhotoUrl: string | null = null;
  private lastBitmapKey: string | null = null;
  private status: G2BridgeStatus = {
    mode: 'connecting',
    message: 'Connexion au pont Even Hub…',
  };
  private unsubscribeHub: (() => void) | null = null;
  private statusListeners = new Set<(status: G2BridgeStatus) => void>();
  private actionListeners = new Set<(action: ControllerAction, detail: string) => void>();
  private lastPayload: G2ViewPayload | null = null;
  private isRendering = false;
  private pendingPayload: G2ViewPayload | null = null;

  onStatusChange(listener: (status: G2BridgeStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  onGlassesAction(listener: (action: ControllerAction, detail: string) => void): () => void {
    this.actionListeners.add(listener);
    return () => this.actionListeners.delete(listener);
  }

  getStatus(): G2BridgeStatus {
    return this.status;
  }

  private setStatus(mode: G2ConnectionMode, message: string): void {
    this.status = { mode, message };
    for (const listener of this.statusListeners) {
      listener(this.status);
    }
  }

  async init(initialPayload: G2ViewPayload): Promise<void> {
    this.lastPayload = initialPayload;

    if (!hasNativeHostBridge()) {
      const detected = await this.waitForHostBridge(1200);
      if (!detected) {
        this.setStatus('standalone', 'Aperçu navigateur (lancez evenhub-simulator pour le bac à sable G2)');
        return;
      }
    }

    try {
      const bridge = await Promise.race([
        waitForEvenAppBridge(),
        new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error('Timeout pont Even App')), 1500),
        ),
      ]);

      this.bridge = bridge;

      this.unsubscribeHub = bridge.onEvenHubEvent((event) => {
        const rawEventType =
          event.textEvent?.eventType ??
          event.listEvent?.eventType ??
          event.sysEvent?.eventType;

        // Ignore single-tap and swipe events on glasses so only double-tap exits cleanly
        if (rawEventType === OsEventTypeList.DOUBLE_CLICK_EVENT) {
          for (const listener of this.actionListeners) {
            listener('decks', 'Double-tap G2 (sortie)');
          }
        }
      });

      const startPayload = this.lastPayload ?? initialPayload;
      const startMode = layoutModeFor(startPayload);
      const startNeedsImage = this.needsImageTransfer(startMode, startPayload, true);
      const startLayout = buildLayout(
        startMode,
        startNeedsImage ? { ...startPayload, header: loadingHeaderFor(startPayload.header) } : startPayload,
      );
      const startupResult = await bridge.createStartUpPageContainer(
        new CreateStartUpPageContainer({
          containerTotalNum: startLayout.containerTotalNum,
          textObject: startLayout.textObject,
          imageObject: startLayout.imageObject,
        }),
      );

      if (startupResult === StartUpPageCreateResult.success) {
        this.startupCreated = true;
        this.currentLayoutMode = startMode;
        this.setStatus('connected', 'Connecté au pont Even Hub (G2 / Simulateur)');
        if (startNeedsImage) {
          await this.pushImageForMode(bridge, startMode, startPayload);
          await this.restoreHeaderAfterImage(bridge, startPayload.header);
        }
        if (this.lastPayload && this.lastPayload !== startPayload) {
          await this.render(this.lastPayload);
        }
      } else {
        this.setStatus('standalone', `Simulateur non actif (code ${startupResult}) — aperçu local`);
      }
    } catch {
      this.bridge = null;
      this.startupCreated = false;
      this.setStatus('standalone', 'Aperçu navigateur (hors simulateur Even Hub)');
    }
  }

  private photoKeyFor(payload: G2ViewPayload): string | null {
    if (!payload.imageUrl) return null;
    const occ = payload.imageOcclusion;
    return occ ? `${payload.imageUrl}:occ-${occ.activeOrd}-${occ.reveal ? 'R' : 'Q'}` : payload.imageUrl;
  }

  private bitmapKeyFor(payload: G2ViewPayload): string | null {
    if (!payload.bitmapText) return null;
    return `${payload.bitmapItalic ? 'i' : 'n'}:${payload.bitmapText}`;
  }

  private needsImageTransfer(
    mode: LayoutMode,
    payload: G2ViewPayload,
    forceFresh: boolean,
  ): boolean {
    if (mode === 'photo' && payload.imageUrl) {
      return forceFresh || this.photoKeyFor(payload) !== this.lastPhotoUrl;
    }
    if (mode === 'image' && payload.bitmapText) {
      return forceFresh || this.bitmapKeyFor(payload) !== this.lastBitmapKey;
    }
    return false;
  }

  private async restoreHeaderAfterImage(bridge: EvenAppBridge, header: string): Promise<void> {
    if (this.pendingPayload) return;
    await bridge.textContainerUpgrade(
      new TextContainerUpgrade({
        containerID: CONTAINER_HEADER.id,
        containerName: CONTAINER_HEADER.name,
        content: header,
      }),
    );
  }

  private async pushImageForMode(
    bridge: EvenAppBridge,
    mode: LayoutMode,
    payload: G2ViewPayload,
  ): Promise<void> {
    if (mode === 'image' && payload.bitmapText) {
      await this.pushBitmapData(bridge, payload.bitmapText, payload.bitmapItalic);
    } else if (mode === 'photo' && payload.imageUrl) {
      await this.pushPhotoData(bridge, payload);
    }
    if (mode !== 'photo') {
      this.lastPhotoUrl = null;
    }
    if (mode !== 'image') {
      this.lastBitmapKey = null;
    }
  }

  private async pushPhotoData(bridge: EvenAppBridge, payload: G2ViewPayload): Promise<void> {
    if (!payload.imageUrl) return;
    let pngBytes: Uint8Array;
    try {
      ({ pngBytes } = await renderImageUrlToG2Png(payload.imageUrl, {
        occlusion: payload.imageOcclusion,
      }));
    } catch {
      return;
    }
    if (pngBytes.length === 0 || this.pendingPayload) return;
    const key = this.photoKeyFor(payload);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (this.pendingPayload) return;
      const res = await bridge.updateImageRawData(
        new ImageRawDataUpdate({
          containerID: CONTAINER_IMAGE.id,
          containerName: CONTAINER_IMAGE.name,
          imageData: pngBytes,
        }),
      );
      if (ImageRawDataUpdateResult.isSuccess(res)) {
        this.lastPhotoUrl = key;
        return;
      }
    }
  }

  private async pushBitmapData(
    bridge: EvenAppBridge,
    text: string,
    italic?: boolean,
  ): Promise<void> {
    const { pngBytes } = await renderTextToG2Png(text, { italic });
    if (pngBytes.length === 0 || this.pendingPayload) return;

    const key = `${italic ? 'i' : 'n'}:${text}`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (this.pendingPayload) return;
      const res = await bridge.updateImageRawData(
        new ImageRawDataUpdate({
          containerID: CONTAINER_IMAGE.id,
          containerName: CONTAINER_IMAGE.name,
          imageData: pngBytes,
        }),
      );
      if (ImageRawDataUpdateResult.isSuccess(res)) {
        this.lastBitmapKey = key;
        return;
      }
    }
  }

  async render(payload: G2ViewPayload): Promise<void> {
    this.lastPayload = payload;
    if (!this.bridge || this.status.mode !== 'connected') {
      return;
    }

    if (this.isRendering) {
      this.pendingPayload = payload;
      return;
    }

    this.isRendering = true;
    try {
      let current: G2ViewPayload | null = payload;
      while (current) {
        this.pendingPayload = null;
        await this.flushPayload(current);
        current = this.pendingPayload;
      }
    } finally {
      this.isRendering = false;
    }
  }

  private async flushPayload(payload: G2ViewPayload): Promise<void> {
    if (!this.bridge || this.status.mode !== 'connected') {
      return;
    }
    const bridge = this.bridge;
    const mode = layoutModeFor(payload);

    try {
      if (!this.startupCreated) {
        const needsImage = this.needsImageTransfer(mode, payload, true);
        const layout = buildLayout(
          mode,
          needsImage ? { ...payload, header: loadingHeaderFor(payload.header) } : payload,
        );
        const result = await bridge.createStartUpPageContainer(
          new CreateStartUpPageContainer({
            containerTotalNum: layout.containerTotalNum,
            textObject: layout.textObject,
            imageObject: layout.imageObject,
          }),
        );
        this.startupCreated = result === StartUpPageCreateResult.success;
        this.currentLayoutMode = mode;
        if (this.startupCreated && needsImage) {
          await this.pushImageForMode(bridge, mode, payload);
          await this.restoreHeaderAfterImage(bridge, payload.header);
        }
        return;
      }

      if (this.currentLayoutMode !== mode) {
        const needsImage = this.needsImageTransfer(mode, payload, true);
        const layout = buildLayout(
          mode,
          needsImage ? { ...payload, header: loadingHeaderFor(payload.header) } : payload,
        );
        const rebuilt = await bridge.rebuildPageContainer(
          new RebuildPageContainer({
            containerTotalNum: layout.containerTotalNum,
            textObject: layout.textObject,
            imageObject: layout.imageObject,
          }),
        );
        if (rebuilt) {
          this.currentLayoutMode = mode;
        }
        this.lastPhotoUrl = null;
        this.lastBitmapKey = null;
        if (needsImage) {
          await this.pushImageForMode(bridge, mode, payload);
          await this.restoreHeaderAfterImage(bridge, payload.header);
        }
        return;
      }

      if (mode === 'blank') {
        return;
      }

      const willPushImage = this.needsImageTransfer(mode, payload, false);
      const headerContent = willPushImage ? loadingHeaderFor(payload.header) : payload.header;

      const upgrades: Array<{ id: number; name: string; content: string }> = [
        { ...CONTAINER_HEADER, content: headerContent },
        { ...CONTAINER_FOOTER, content: payload.footer },
      ];
      if (mode === 'text') {
        upgrades.push({ ...CONTAINER_BODY, content: payload.body });
      } else if (mode === 'photo') {
        upgrades.push({ ...CONTAINER_BODY, content: payload.imageCaption ?? payload.body });
      }

      let allOk = true;
      for (const up of upgrades) {
        const ok = await bridge.textContainerUpgrade(
          new TextContainerUpgrade({
            containerID: up.id,
            containerName: up.name,
            content: up.content,
          }),
        );
        allOk = allOk && Boolean(ok);
      }

      let needsImage = willPushImage;
      if (!allOk) {
        needsImage = this.needsImageTransfer(mode, payload, true);
        const layout = buildLayout(
          mode,
          needsImage ? { ...payload, header: loadingHeaderFor(payload.header) } : payload,
        );
        await bridge.rebuildPageContainer(
          new RebuildPageContainer({
            containerTotalNum: layout.containerTotalNum,
            textObject: layout.textObject,
            imageObject: layout.imageObject,
          }),
        );
        this.lastPhotoUrl = null;
        this.lastBitmapKey = null;
      }
      if (needsImage) {
        await this.pushImageForMode(bridge, mode, payload);
        await this.restoreHeaderAfterImage(bridge, payload.header);
      }
    } catch {
      // Keep companion UI working even if bridge disconnects
    }
  }

  async reconnect(): Promise<void> {
    if (this.unsubscribeHub) {
      this.unsubscribeHub();
      this.unsubscribeHub = null;
    }
    this.startupCreated = false;
    this.lastPhotoUrl = null;
    this.lastBitmapKey = null;
    this.bridge = null;
    this.setStatus('connecting', 'Reconnexion au pont Even Hub…');
    if (this.lastPayload) {
      await this.init(this.lastPayload);
    }
  }

  async requestExit(): Promise<void> {
    try {
      await this.bridge?.shutDownPageContainer(1);
    } catch {
      // Ignore exit errors outside glasses host
    }
  }

  dispose(): void {
    if (this.unsubscribeHub) {
      this.unsubscribeHub();
      this.unsubscribeHub = null;
    }
  }

  private waitForHostBridge(timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (hasNativeHostBridge()) {
        resolve(true);
        return;
      }
      const start = Date.now();
      const timer = window.setInterval(() => {
        if (hasNativeHostBridge()) {
          window.clearInterval(timer);
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          window.clearInterval(timer);
          resolve(false);
        }
      }, 100);
    });
  }
}
