import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Channel } from "@/types/channel";
import type {
  JioAuthState,
  JioCatalogItem,
  JioEpgResponse,
  JioErrorCode,
} from "../modules/jiotv-player/src/types";
import {
  getJioTVAdapter,
  toJioTVChannelId,
  toJioTVSentinelUrl,
} from "@/services/jiotv-adapter";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import {
  acquireJioEpgSlot,
  clearInFlightJioEpg,
  deleteInFlightJioEpg,
  getInFlightJioEpg,
  setInFlightJioEpg,
} from "@/services/jio-epg-limiter";

const CATALOG_PAGE_LIMIT = 1500;
export const MAX_IN_MEMORY_EPG = 50;

const epgOrderCache = new WeakMap<Record<string, JioEpgResponse>, string[]>();

export function upsertEpgLru(
  map: Record<string, JioEpgResponse>,
  channelId: string,
  entry: JioEpgResponse,
  max: number = MAX_IN_MEMORY_EPG
): Record<string, JioEpgResponse> {
  const prevOrder = epgOrderCache.get(map) ?? Object.keys(map);
  const filteredOrder = prevOrder.filter((k) => k !== channelId && Object.prototype.hasOwnProperty.call(map, k));
  filteredOrder.push(channelId);
  const keepCount = Math.max(0, max);
  const nextOrder =
    filteredOrder.length > keepCount
      ? filteredOrder.slice(filteredOrder.length - keepCount)
      : filteredOrder;

  const next: Record<string, JioEpgResponse> = Object.create(null);
  for (const k of nextOrder) {
    next[k] = k === channelId ? entry : map[k];
  }
  epgOrderCache.set(next, nextOrder);
  return next;
}

const KNOWN_ERROR_CODES = new Set<JioErrorCode>([
  "JIO_NETWORK_ERROR",
  "JIO_AUTH_INVALID_OTP",
  "JIO_AUTH_OTP_COOLDOWN",
  "JIO_AUTH_ATTEMPTS_EXCEEDED",
  "JIO_AUTH_INVALID_PHONE",
  "JIO_AUTH_NON_JIO_NUMBER",
  "JIO_REAUTH_REQUIRED",
  "JIO_PLAN_3012",
  "JIO_GEO_BLOCKED",
  "JIO_RATE_LIMITED_429",
  "JIO_INSECURE_TRANSPORT",
  "JIO_DRM_UNSUPPORTED",
  "JIO_DRM_LICENSE_DENIED",
  "JIO_CIRCUIT_OPEN",
  "JIO_QUARANTINED",
  "JIO_VAULT_UNAVAILABLE",
  "JIO_CATALOG_ERROR",
  "JIO_EPG_ERROR",
  "JIO_PLAYBACK_ERROR",
]);

function normalizeErrorCode(err: unknown, fallback: JioErrorCode): JioErrorCode {
  if (typeof err === "string" && KNOWN_ERROR_CODES.has(err as JioErrorCode)) {
    return err as JioErrorCode;
  }
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === "string" && KNOWN_ERROR_CODES.has(code as JioErrorCode)) {
      return code as JioErrorCode;
    }
  }
  const msg =
    err && typeof err === "object" && "message" in err
      ? String((err as { message: unknown }).message)
      : "";
  for (const code of KNOWN_ERROR_CODES) {
    if (msg.includes(code)) return code;
  }
  return fallback;
}

function mapCatalogItem(item: JioCatalogItem, idx: number): Channel {
  return {
    id: item.id || toJioTVChannelId(item.channelId),
    name: item.name,
    url: toJioTVSentinelUrl(item.channelId),
    logo: item.logo || undefined,
    category: item.category || "Others",
    language: item.language || "Others",
    isHD: Boolean(item.isHd),
    isLive: true,
    source: "jiotv",
    channelNumber: idx + 1,
    drmType: item.drmType,
  };
}

function buildCatalogIndices(catalog: Channel[]) {
  const channelById: Record<string, Channel> = {};
  const categorySet = new Set<string>();
  const languageSet = new Set<string>();
  for (const ch of catalog) {
    channelById[ch.id] = ch;
    if (ch.category) categorySet.add(ch.category);
    if (ch.language) languageSet.add(ch.language);
  }
  return {
    channelById,
    categories: Array.from(categorySet).sort(),
    languages: Array.from(languageSet).sort(),
  };
}

export interface JioTVPersistedPrefs {
  enabled: boolean;
  previewEnabled: boolean;
  selectedLanguage: string | null;
  selectedCategory: string | null;
}

export interface JioTVState extends JioTVPersistedPrefs {
  authState: JioAuthState;
  maskedMobile: string;
  quarantined: boolean;
  forceWidevineL3: boolean;
  isLowRamDevice: boolean;
  isOnline: boolean;
  catalog: Channel[];
  channelById: Record<string, Channel>;
  categories: string[];
  languages: string[];
  epgByChannel: Record<string, JioEpgResponse>;
  syncing: boolean;
  lastError: JioErrorCode | null;
  returnToChannelId: string | null;
  setEnabled: (enabled: boolean) => void;
  setPreviewEnabled: (previewEnabled: boolean) => void;
  setSelectedLanguage: (language: string | null) => void;
  setSelectedCategory: (category: string | null) => void;
  clearFilters: () => void;
  setReturnToChannelId: (channelId: string | null) => void;
  refreshStatus: () => void;
  sendOtp: (mobile: string) => Promise<{ cooldownSec: number } | null>;
  verifyOtp: (mobile: string, otp: string) => Promise<boolean>;
  syncCatalog: () => Promise<number>;
  loadCatalogFromCache: () => Promise<number>;
  loadEpg: (channelId: string, forceRefresh?: boolean) => Promise<JioEpgResponse | null>;
  logout: () => Promise<boolean>;
  resetQuarantine: () => Promise<boolean>;
  resetDrmPreference: () => Promise<boolean>;
}

let logoutGeneration = 0;

export const useJioTVStore = create<JioTVState>()(
  persist(
    (set, get) => ({
      enabled: false,
      previewEnabled: false,
      selectedLanguage: null,
      selectedCategory: null,
      authState: "LOGGED_OUT",
      maskedMobile: "",
      quarantined: false,
      forceWidevineL3: false,
      isLowRamDevice: false,
      isOnline: true,
      catalog: [],
      channelById: {},
      categories: [],
      languages: [],
      epgByChannel: Object.create(null) as Record<string, JioEpgResponse>,
      syncing: false,
      lastError: null,
      returnToChannelId: null,

      setEnabled: (enabled) => set({ enabled }),
      setPreviewEnabled: (previewEnabled) =>
        set((state) => ({
          previewEnabled: state.isLowRamDevice ? false : previewEnabled,
        })),
      setSelectedLanguage: (selectedLanguage) => set({ selectedLanguage }),
      setSelectedCategory: (selectedCategory) => set({ selectedCategory }),
      clearFilters: () => set({ selectedLanguage: null, selectedCategory: null }),
      setReturnToChannelId: (returnToChannelId) => set({ returnToChannelId }),

      refreshStatus: () => {
        const adapter = getJioTVAdapter();
        const status = adapter.getStatus();
        const caps = adapter.getDeviceCapabilities();
        set({
          authState: status.authState,
          maskedMobile: status.maskedMobile,
          quarantined: status.quarantined,
          forceWidevineL3: status.forceWidevineL3,
          isLowRamDevice: caps.isLowRamDevice,
          isOnline: caps.isOnline,
          previewEnabled: caps.isLowRamDevice ? false : get().previewEnabled,
        });
      },

      sendOtp: async (mobile) => {
        const gen = logoutGeneration;
        set({ lastError: null });
        try {
          const res = await getJioTVAdapter().sendOtp(mobile);
          return res;
        } catch (err) {
          if (gen === logoutGeneration) {
            set({ lastError: normalizeErrorCode(err, "JIO_NETWORK_ERROR") });
          }
          return null;
        }
      },

      verifyOtp: async (mobile, otp) => {
        const gen = logoutGeneration;
        set({ lastError: null });
        try {
          const status = await getJioTVAdapter().verifyOtp(mobile, otp);
          if (gen !== logoutGeneration) return false;
          set({
            authState: status.authState,
            maskedMobile: status.maskedMobile,
            quarantined: status.quarantined,
            forceWidevineL3: status.forceWidevineL3,
          });
          return status.authState === "LOGGED_IN";
        } catch (err) {
          if (gen === logoutGeneration) {
            set({ lastError: normalizeErrorCode(err, "JIO_AUTH_INVALID_OTP") });
          }
          return false;
        }
      },

      syncCatalog: async () => {
        const gen = logoutGeneration;
        set({ syncing: true, lastError: null });
        try {
          await getJioTVAdapter().syncCatalog();
          if (gen !== logoutGeneration) return 0;
          const count = await get().loadCatalogFromCache();
          if (gen !== logoutGeneration) return 0;
          set({ syncing: false });
          return count;
        } catch (err) {
          if (gen === logoutGeneration) {
            set({
              syncing: false,
              lastError: normalizeErrorCode(err, "JIO_CATALOG_ERROR"),
            });
          }
          return 0;
        }
      },

      loadCatalogFromCache: async () => {
        const gen = logoutGeneration;
        try {
          const raw = await getJioTVAdapter().listChannels(null, null, CATALOG_PAGE_LIMIT, 0);
          if (gen !== logoutGeneration) return 0;
          const catalog = raw.map(mapCatalogItem);
          const indices = buildCatalogIndices(catalog);
          set({
            catalog,
            channelById: indices.channelById,
            categories: indices.categories,
            languages: indices.languages,
          });
          return catalog.length;
        } catch (err) {
          if (gen === logoutGeneration) {
            set({ lastError: normalizeErrorCode(err, "JIO_CATALOG_ERROR") });
          }
          return 0;
        }
      },

      loadEpg: (channelId, forceRefresh = false) => {
        const cleanId = channelId.trim();
        if (!cleanId) return Promise.resolve(null);
        const gen = logoutGeneration;
        const inflight = getInFlightJioEpg(cleanId);
        if (inflight) {
          inflight
            .then((res) => {
              if (gen === logoutGeneration && res) {
                set((state) => ({
                  epgByChannel: upsertEpgLru(state.epgByChannel, cleanId, res),
                }));
              }
            })
            .catch(() => {});
          return inflight;
        }
        const release = acquireJioEpgSlot();
        if (!release) {
          return Promise.resolve(get().epgByChannel[cleanId] ?? null);
        }

        let settled = false;
        let task!: Promise<JioEpgResponse | null>;
        task = (async () => {
          let cachedFallback: JioEpgResponse | null = null;
          try {
            const adapter = getJioTVAdapter();
            const cached = await adapter.getEpg(cleanId);
            if (gen !== logoutGeneration) return null;
            if (!forceRefresh && !cached.isStale && cached.programs.length > 0) {
              set((state) => ({
                epgByChannel: upsertEpgLru(state.epgByChannel, cleanId, cached),
              }));
              return cached;
            }
            if (cached.programs.length > 0) {
              cachedFallback = cached;
            }
            const refreshed = await adapter.refreshEpg(cleanId);
            if (gen !== logoutGeneration) return null;
            set((state) => ({
              epgByChannel: upsertEpgLru(state.epgByChannel, cleanId, refreshed),
            }));
            return refreshed;
          } catch {
            if (gen !== logoutGeneration) return null;
            if (cachedFallback) {
              set((state) => ({
                epgByChannel: upsertEpgLru(state.epgByChannel, cleanId, cachedFallback!),
              }));
              return cachedFallback;
            }
            return get().epgByChannel[cleanId] ?? null;
          } finally {
            settled = true;
            deleteInFlightJioEpg(cleanId, task);
            release();
          }
        })();

        if (!settled) {
          setInFlightJioEpg(cleanId, task);
        }
        return task;
      },

      logout: async () => {
        logoutGeneration += 1;
        clearInFlightJioEpg();
        let ok = false;
        try {
          ok = await getJioTVAdapter().logout();
        } catch {
          ok = false;
        } finally {
          set({
            authState: "LOGGED_OUT",
            maskedMobile: "",
            catalog: [],
            channelById: {},
            categories: [],
            languages: [],
            epgByChannel: Object.create(null) as Record<string, JioEpgResponse>,
            syncing: false,
            returnToChannelId: null,
            lastError: null,
          });
          const nav = useTVNavigationStore.getState();
          nav.setActiveSource("iptv");
          nav.clearJioTVFocusMemory();
        }
        return ok;
      },

      resetQuarantine: async () => {
        const ok = await getJioTVAdapter().resetQuarantine();
        if (ok) set({ quarantined: false, lastError: null });
        return ok;
      },

      resetDrmPreference: async () => {
        const ok = await getJioTVAdapter().resetDrmPreference();
        if (ok) set({ forceWidevineL3: false });
        return ok;
      },
    }),
    {
      name: "doggytv-jiotv-prefs",
      storage: createJSONStorage(() => AsyncStorage),
      // Strictly persist ONLY lightweight prefs (< 4 KB). Never persist tokens, channels, or EPG.
      partialize: (state): JioTVPersistedPrefs => ({
        enabled: state.enabled,
        previewEnabled: state.previewEnabled,
        selectedLanguage: state.selectedLanguage,
        selectedCategory: state.selectedCategory,
      }),
    }
  )
);
