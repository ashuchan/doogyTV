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

const MAX_CONCURRENT_EPG_FETCHES = 2;
const CATALOG_PAGE_LIMIT = 1500;

const KNOWN_ERROR_CODES = new Set<JioErrorCode>([
  "JIO_NETWORK_ERROR",
  "JIO_AUTH_INVALID_OTP",
  "JIO_AUTH_OTP_COOLDOWN",
  "JIO_AUTH_ATTEMPTS_EXCEEDED",
  "JIO_AUTH_INVALID_PHONE",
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

const activeEpgRequests = new Map<string, Promise<JioEpgResponse | null>>();
let runningEpgFetches = 0;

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
      epgByChannel: {},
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
        set({ lastError: null });
        try {
          const res = await getJioTVAdapter().sendOtp(mobile);
          return res;
        } catch (err) {
          set({ lastError: normalizeErrorCode(err, "JIO_NETWORK_ERROR") });
          return null;
        }
      },

      verifyOtp: async (mobile, otp) => {
        set({ lastError: null });
        try {
          const status = await getJioTVAdapter().verifyOtp(mobile, otp);
          set({
            authState: status.authState,
            maskedMobile: status.maskedMobile,
            quarantined: status.quarantined,
            forceWidevineL3: status.forceWidevineL3,
          });
          return status.authState === "LOGGED_IN";
        } catch (err) {
          set({ lastError: normalizeErrorCode(err, "JIO_AUTH_INVALID_OTP") });
          return false;
        }
      },

      syncCatalog: async () => {
        set({ syncing: true, lastError: null });
        try {
          await getJioTVAdapter().syncCatalog();
          const count = await get().loadCatalogFromCache();
          set({ syncing: false });
          return count;
        } catch (err) {
          set({
            syncing: false,
            lastError: normalizeErrorCode(err, "JIO_CATALOG_ERROR"),
          });
          return 0;
        }
      },

      loadCatalogFromCache: async () => {
        try {
          const raw = await getJioTVAdapter().listChannels(null, null, CATALOG_PAGE_LIMIT, 0);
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
          set({ lastError: normalizeErrorCode(err, "JIO_CATALOG_ERROR") });
          return 0;
        }
      },

      loadEpg: (channelId, forceRefresh = false) => {
        const cleanId = channelId.trim();
        if (!cleanId) return Promise.resolve(null);
        const inflight = activeEpgRequests.get(cleanId);
        if (inflight) return inflight;
        if (runningEpgFetches >= MAX_CONCURRENT_EPG_FETCHES) {
          return Promise.resolve(get().epgByChannel[cleanId] ?? null);
        }

        const task = (async () => {
          runningEpgFetches += 1;
          try {
            const adapter = getJioTVAdapter();
            const cached = await adapter.getEpg(cleanId);
            if (!forceRefresh && !cached.isStale && cached.programs.length > 0) {
              set((state) => ({
                epgByChannel: { ...state.epgByChannel, [cleanId]: cached },
              }));
              return cached;
            }
            const refreshed = await adapter.refreshEpg(cleanId);
            set((state) => ({
              epgByChannel: { ...state.epgByChannel, [cleanId]: refreshed },
            }));
            return refreshed;
          } catch {
            return get().epgByChannel[cleanId] ?? null;
          } finally {
            runningEpgFetches = Math.max(0, runningEpgFetches - 1);
            activeEpgRequests.delete(cleanId);
          }
        })();

        activeEpgRequests.set(cleanId, task);
        return task;
      },

      logout: async () => {
        const ok = await getJioTVAdapter().logout();
        set({
          authState: "LOGGED_OUT",
          maskedMobile: "",
          catalog: [],
          channelById: {},
          categories: [],
          languages: [],
          epgByChannel: {},
          returnToChannelId: null,
          lastError: null,
        });
        const nav = useTVNavigationStore.getState();
        nav.setActiveSource("iptv");
        nav.clearJioTVFocusMemory();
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
