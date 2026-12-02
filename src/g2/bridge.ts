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
import { G2_IMAGE_HEIGHT, G2_IMAGE_WIDTH, renderTextToG2Png } from './glyphRenderer';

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

function buildBitmapLayout(payload: G2ViewPayload): {
  textObject: TextContainerProperty[];
  imageObject: ImageContainerProperty[];
} {
  return {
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

export class G2Bridge {
  private bridge: EvenAppBridge | null = null;
  private startupCreated = false;
  private currentLayoutMode: 'text' | 'image' = 'text';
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
        const hasEventPayload = Boolean(event.textEvent || event.listEvent || event.sysEvent);
        const rawEventType =
          event.textEvent?.eventType ??
          event.listEvent?.eventType ??
          event.sysEvent?.eventType;

        if (!hasEventPayload) return;
        const eventType = rawEventType ?? OsEventTypeList.CLICK_EVENT;

        let action: ControllerAction | null = null;
        let label = 'G2';
        if (eventType === OsEventTypeList.CLICK_EVENT) {
          action = 'primary';
          label = 'Tap G2 / R1';
        } else if (eventType === OsEventTypeList.DOUBLE_CLICK_EVENT) {
          action = 'undo';
          label = 'Double-tap G2';
        } else if (eventType === OsEventTypeList.SCROLL_TOP_EVENT) {
          action = 'up';
          label = 'Swipe ↑ G2';
        } else if (eventType === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
          action = 'down';
          label = 'Swipe ↓ G2';
        }

        if (action) {
          for (const listener of this.actionListeners) {
            listener(action, label);
          }
        }
      });

      const startPayload = this.lastPayload ?? initialPayload;
      const wantBitmap = Boolean(startPayload.useBitmap && startPayload.bitmapText);
      const startupResult = wantBitmap
        ? await this.createBitmapStartup(bridge, startPayload)
        : await bridge.createStartUpPageContainer(
            new CreateStartUpPageContainer({
              containerTotalNum: 3,
              textObject: buildTextContainers(startPayload),
            }),
          );

      if (startupResult === StartUpPageCreateResult.success) {
        this.startupCreated = true;
        this.currentLayoutMode = wantBitmap ? 'image' : 'text';
        this.setStatus('connected', 'Connecté au pont Even Hub (G2 / Simulateur)');
        if (wantBitmap && startPayload.bitmapText) {
          await this.pushBitmapData(bridge, startPayload.bitmapText, startPayload.bitmapItalic);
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

  private async createBitmapStartup(
    bridge: EvenAppBridge,
    payload: G2ViewPayload,
  ): Promise<StartUpPageCreateResult> {
    const layout = buildBitmapLayout(payload);
    return bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer({
        containerTotalNum: 3,
        textObject: layout.textObject,
        imageObject: layout.imageObject,
      }),
    );
  }

  private async pushBitmapData(
    bridge: EvenAppBridge,
    text: string,
    italic?: boolean,
  ): Promise<void> {
    const { pngBytes } = await renderTextToG2Png(text, { italic });
    if (pngBytes.length === 0) return;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await bridge.updateImageRawData(
        new ImageRawDataUpdate({
          containerID: CONTAINER_IMAGE.id,
          containerName: CONTAINER_IMAGE.name,
          imageData: pngBytes,
        }),
      );
      if (ImageRawDataUpdateResult.isSuccess(res)) {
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

    const wantBitmap = Boolean(payload.useBitmap && payload.bitmapText);

    try {
      if (!this.startupCreated) {
        const result = wantBitmap
          ? await this.createBitmapStartup(this.bridge, payload)
          : await this.bridge.createStartUpPageContainer(
              new CreateStartUpPageContainer({
                containerTotalNum: 3,
                textObject: buildTextContainers(payload),
              }),
            );
        this.startupCreated = result === StartUpPageCreateResult.success;
        this.currentLayoutMode = wantBitmap ? 'image' : 'text';
        if (this.startupCreated && wantBitmap && payload.bitmapText) {
          await this.pushBitmapData(this.bridge, payload.bitmapText, payload.bitmapItalic);
        }
        return;
      }

      if (wantBitmap && payload.bitmapText) {
        if (this.currentLayoutMode !== 'image') {
          const layout = buildBitmapLayout(payload);
          const rebuilt = await this.bridge.rebuildPageContainer(
            new RebuildPageContainer({
              containerTotalNum: 3,
              textObject: layout.textObject,
              imageObject: layout.imageObject,
            }),
          );
          if (rebuilt) {
            this.currentLayoutMode = 'image';
          }
        } else {
          const okHeader = await this.bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: CONTAINER_HEADER.id,
              containerName: CONTAINER_HEADER.name,
              content: payload.header,
            }),
          );
          const okFooter = await this.bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: CONTAINER_FOOTER.id,
              containerName: CONTAINER_FOOTER.name,
              content: payload.footer,
            }),
          );
          if (!okHeader || !okFooter) {
            const layout = buildBitmapLayout(payload);
            await this.bridge.rebuildPageContainer(
              new RebuildPageContainer({
                containerTotalNum: 3,
                textObject: layout.textObject,
                imageObject: layout.imageObject,
              }),
            );
          }
        }
        await this.pushBitmapData(this.bridge, payload.bitmapText, payload.bitmapItalic);
        return;
      }

      if (this.currentLayoutMode !== 'text') {
        const rebuilt = await this.bridge.rebuildPageContainer(
          new RebuildPageContainer({
            containerTotalNum: 3,
            textObject: buildTextContainers(payload),
          }),
        );
        if (rebuilt) {
          this.currentLayoutMode = 'text';
        }
        return;
      }

      const okHeader = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: CONTAINER_HEADER.id,
          containerName: CONTAINER_HEADER.name,
          content: payload.header,
        }),
      );
      const okBody = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: CONTAINER_BODY.id,
          containerName: CONTAINER_BODY.name,
          content: payload.body,
        }),
      );
      const okFooter = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: CONTAINER_FOOTER.id,
          containerName: CONTAINER_FOOTER.name,
          content: payload.footer,
        }),
      );

      if (!okHeader || !okBody || !okFooter) {
        await this.bridge.rebuildPageContainer(
          new RebuildPageContainer({
            containerTotalNum: 3,
            textObject: buildTextContainers(payload),
          }),
        );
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
    this.bridge = null;
    this.setStatus('connecting', 'Reconnexion au pont Even Hub…');
    if (this.lastPayload) {
      await this.init(this.lastPayload);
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
