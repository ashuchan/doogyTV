import {
  createJioTVAdapter,
  getJioTVPlayerView,
  type JioTVAdapter,
  type JioTVPlayerViewProps,
} from "../modules/jiotv-player/src";
import type { ComponentType } from "react";

export const JIOTV_ID_PREFIX = "jiotv:";
export const JIOTV_URL_PREFIX = "jiotv://channel/";

export function isJioTVChannelId(id: string | undefined | null): boolean {
  return typeof id === "string" && id.startsWith(JIOTV_ID_PREFIX) && id.length > JIOTV_ID_PREFIX.length;
}

export function extractJioTVChannelId(id: string | undefined | null): string | null {
  if (!isJioTVChannelId(id)) return null;
  return (id as string).slice(JIOTV_ID_PREFIX.length);
}

export function toJioTVChannelId(rawId: string): string {
  return `${JIOTV_ID_PREFIX}${rawId.trim()}`;
}

export function toJioTVSentinelUrl(rawId: string): string {
  return `${JIOTV_URL_PREFIX}${rawId.trim()}`;
}

let cachedAdapter: JioTVAdapter | null = null;

export function getJioTVAdapter(): JioTVAdapter {
  if (!cachedAdapter) {
    cachedAdapter = createJioTVAdapter();
  }
  return cachedAdapter;
}

export function resetJioTVAdapterForTest(): void {
  cachedAdapter = null;
}

export function getJioTVNativePlayerView(): ComponentType<JioTVPlayerViewProps> | null {
  return getJioTVPlayerView();
}
