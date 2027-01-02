import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { AppState, StyleSheet, View, Text, Pressable, Platform, Dimensions, FlatList } from "react-native";
import { Video, ResizeMode } from "expo-av";
import { StatusBar } from "expo-status-bar";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore, getPlaylistIndex } from "@/store/playlist-store";
import { useFavoritesStore, getFavoriteSet } from "@/store/favorites-store";
import { useCustomGroupStore, getGroupCountMap } from "@/store/custom-group-store";
import { useRecentlyWatchedStore } from "@/store/recently-watched-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import {
  extractJioTVChannelId,
  getJioTVAdapter,
  getJioTVNativePlayerView,
  isJioTVChannelId,
} from "@/services/jiotv-adapter";
import { canUseCorsProxy, isSafeHttpUrl } from "@/utils/m3u-parser";
import { sanitizePlayerRouteId } from "@/utils/deep-link-validator";
import { parseChannelCategories } from "@/utils/category-utils";
import { catalogDb } from "@/services/catalog-db";
import { tvMemory } from "@/modules/tv-memory";
import { epgService, isIptvEpgBuildEnabled } from "@/services/epg-service";
import type { EpgProgramItem } from "@/modules/tv-memory/src/types";
import { Channel } from "@/types/channel";
import {
  ArrowLeft,
  Calendar,
  FolderPlus,
  Heart,
  Languages,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  Menu,
} from "lucide-react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import {
  isTVDevice,
  isLargeScreen,
  isGoogleTV,
  TV_COLORS,
  TV_OVERSCAN_X,
  TV_OVERSCAN_Y,
} from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { CuteLoadingIndicator } from "@/components/CuteLoadingIndicator";
import { JioTVTrackDrawer, type TrackOption } from "@/components/JioTVTrackDrawer";
import {
  JioTVErrorRecoveryModal,
  type RecoveryActionKey,
} from "@/components/JioTVErrorRecoveryModal";
import { JioTVLoginModal } from "@/components/JioTVLoginModal";
import { AddToGroupModal } from "@/components/AddToGroupModal";
import type { JioErrorCode } from "../modules/jiotv-player/src/types";

type HudActionId =
  | "back"
  | "play"
  | "mute"
  | "guide"
  | "audio"
  | "quality"
  | "favorite"
  | "groups"
  | "fullscreen"
  | "full-guide";

const PLAYER_GUIDE_SCOPE_ID = "player-guide";
const GUIDE_ITEM_HEIGHT = 56;
const JIO_ZAP_DEBOUNCE_MS = 350;
const BG_UNLOAD_DELAY_MS = 30_000;
const FULL_GUIDE_UNLOAD_TIMEOUT_MS = 1500;
const OVERSCAN_X = TV_OVERSCAN_X ?? 48;
const OVERSCAN_Y = TV_OVERSCAN_Y ?? 27;

function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve();
      }
    }, timeoutMs);
    promise
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        if (!done) {
          done = true;
          resolve();
        }
      });
  });
}

export default function PlayerScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const sanitizedRouteId = useMemo(() => sanitizePlayerRouteId(id), [id]);
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const favorites = useFavoritesStore((s) => s.favorites);
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);
  const addToRecentlyWatched = useRecentlyWatchedStore((s) => s.addToRecentlyWatched);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);
  const setActiveSource = useTVNavigationStore((s) => s.setActiveSource);
  const topScope = useTVNavigationStore(
    (s) => s.focusScopeStack[s.focusScopeStack.length - 1]
  );
  const jioCatalog = useJioTVStore((s) => s.catalog);
  const jioChannelById = useJioTVStore((s) => s.channelById);
  const jioEpgByChannel = useJioTVStore((s) => s.epgByChannel);
  const jioLoadEpg = useJioTVStore((s) => s.loadEpg);
  const setReturnToChannelId = useJioTVStore((s) => s.setReturnToChannelId);
  const isScreenFocused = useIsFocused();

  const videoRef = useRef<Video>(null);
  const webVideoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<any>(null);
  const guideFlatListRef = useRef<FlatList<any>>(null);
  const controlsTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const guideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bgUnloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastChannelIdRef = useRef<string | undefined>(undefined);
  const isZapActionRef = useRef(false);
  const needsReloadRef = useRef(false);
  const isMountedRef = useRef(true);
  const isNavigatingToGuideRef = useRef(false);

  const [appState, setAppState] = useState<string>(AppState.currentState || "active");
  const isForeground = appState !== "background" && appState !== "inactive";
  const [status, setStatus] = useState<any>({ isPlaying: true });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [guideVisible, setGuideVisible] = useState(false);
  const [isNavigatingToGuide, setIsNavigatingToGuide] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [jioErrorCode, setJioErrorCode] = useState<JioErrorCode | null>(null);
  const [jioLoginVisible, setJioLoginVisible] = useState(false);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const [currentChannelId, setCurrentChannelId] = useState<string | undefined>(sanitizedRouteId);
  const [focusedGuideIdx, setFocusedGuideIdx] = useState<number>(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const [urlRetryNonce, setUrlRetryNonce] = useState(0);
  const [trackDrawerMode, setTrackDrawerMode] = useState<"audio" | "quality" | null>(null);
  const [audioOptions, setAudioOptions] = useState<TrackOption[]>([]);
  const [qualityOptions, setQualityOptions] = useState<TrackOption[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<string>("auto");
  const [selectedQualityId, setSelectedQualityId] = useState<string>("auto");

  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const isLandscape = dimensions.width > dimensions.height;
  const inverted = colors.textInverted || "#101116";
  const isJioTV = isJioTVChannelId(currentChannelId);
  const jioRawId = extractJioTVChannelId(currentChannelId);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const fullGuideEnabled = isIptvEpgBuildEnabled();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Stop native JioTV ExoPlayer playback on unmount OR when switching away from jiotv:* (e.g. -> M3U)
  useEffect(() => {
    if (!isJioTV || Platform.OS === "web") return undefined;
    return () => {
      getJioTVAdapter().stopPlayback().catch(() => {});
    };
  }, [isJioTV]);

  // Lock-free playback preemption canceling active background sync
  useEffect(() => {
    tvMemory.epgAcquirePlaybackPreemption("player");
    return () => {
      tvMemory.epgReleasePlaybackPreemption("player");
    };
  }, []);

  const hudActions: HudActionId[] = useMemo(() => {
    const suffix: HudActionId[] = fullGuideEnabled ? ["full-guide"] : [];
    if (isTV && isJioTV) {
      // Invariant: indices 0..3 are strictly ['play', 'mute', 'guide', 'favorite']
      return ["play", "mute", "guide", "favorite", "audio", "quality", "groups", ...suffix];
    }
    if (isTV) {
      return ["play", "mute", "guide", "favorite", "groups", ...suffix];
    }
    if (isJioTV) {
      return ["back", "play", "mute", "guide", "favorite", "audio", "quality", "groups", ...suffix];
    }
    return ["back", "play", "mute", "guide", "favorite", "groups", "fullscreen", ...suffix];
  }, [isTV, isJioTV, fullGuideEnabled]);

  const playHudIdx = Math.max(0, hudActions.indexOf("play"));
  const [hudFocusIdx, setHudFocusIdx] = useState<number>(playHudIdx);

  useEffect(() => {
    setHudFocusIdx((idx) => (idx >= hudActions.length ? playHudIdx : idx));
  }, [hudActions.length, playHudIdx]);

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const playlistIndex = useMemo(() => getPlaylistIndex(safePlaylists), [safePlaylists]);

  const [dbChannel, setDbChannel] = useState<Channel | null>(null);
  const [decryptedStreamUrl, setDecryptedStreamUrl] = useState<string | null>(null);
  const [dbCategoryChannels, setDbCategoryChannels] = useState<Channel[]>([]);

  useEffect(() => {
    if (!currentChannelId || isJioTV) {
      setDbChannel(null);
      setDecryptedStreamUrl(null);
      return;
    }
    let cancelled = false;

    // Check in-memory channels first
    const inMem = playlistIndex.channelById.get(currentChannelId);
    const inMemUrl = inMem && typeof inMem.url === "string" ? inMem.url.trim() : "";
    if (inMem) {
      setDbChannel(inMem);
      if (inMemUrl) {
        setDecryptedStreamUrl(inMemUrl);
      }
    } else {
      catalogDb.getChannel(currentChannelId).then((ch) => {
        if (!cancelled && ch) setDbChannel(ch);
      }).catch(console.error);
    }

    if (!inMemUrl) {
      catalogDb
        .getDecryptedStreamUrl(currentChannelId)
        .then((url) => {
          if (cancelled) return;
          const resolved = typeof url === "string" ? url.trim() : "";
          if (resolved) {
            setDecryptedStreamUrl(resolved);
          } else {
            setDecryptedStreamUrl(null);
            setError("Failed to load the stream. Please try again later.");
            setLoading(false);
          }
        })
        .catch((err) => {
          console.error(err);
          if (cancelled) return;
          setDecryptedStreamUrl(null);
          setError("Failed to load the stream. Please try again later.");
          setLoading(false);
        });
    }

    return () => {
      cancelled = true;
      setDecryptedStreamUrl(null); // Wipe immediately on zap or unmount
    };
  }, [currentChannelId, isJioTV, playlistIndex, urlRetryNonce]);

  const channel = useMemo(() => {
    if (!currentChannelId) return undefined;
    if (isJioTV) {
      return jioChannelById[currentChannelId];
    }
    return playlistIndex.channelById.get(currentChannelId) ?? dbChannel ?? undefined;
  }, [isJioTV, jioChannelById, playlistIndex, currentChannelId, dbChannel]);

  const activeStreamUrl = useMemo(() => {
    if (isJioTV) return "";
    return decryptedStreamUrl || channel?.url || "";
  }, [isJioTV, decryptedStreamUrl, channel?.url]);

  useEffect(() => {
    if (!channel || isJioTV) return;
    let cancelled = false;
    const primaryCategory = parseChannelCategories(channel.category)[0];
    const inMem = primaryCategory ? playlistIndex.channelsByCategory[primaryCategory] : [];
    if (inMem && inMem.length > 0) {
      setDbCategoryChannels(inMem);
      return;
    }

    catalogDb.getCachedChannelsPaged({ category: primaryCategory ?? undefined, limit: 60 }).then((res) => {
      if (!cancelled && res.channels.length > 0) {
        setDbCategoryChannels(res.channels);
      }
    }).catch(console.error);

    return () => {
      cancelled = true;
    };
  }, [channel, isJioTV, playlistIndex]);

  const categoryChannels = useMemo(() => {
    if (!channel) return [];
    if (isJioTV) {
      const sameCat = jioCatalog.filter((c) => c.category === channel.category);
      return sameCat.length > 0 ? sameCat : jioCatalog;
    }
    const primaryCategory = parseChannelCategories(channel.category)[0];
    if (!primaryCategory) {
      const inMem = playlistIndex.allChannels.filter((c) => c.category === channel.category);
      return inMem.length > 0 ? inMem : dbCategoryChannels;
    }
    const inMem = playlistIndex.channelsByCategory[primaryCategory];
    if (inMem && inMem.length > 0) return inMem;
    return dbCategoryChannels;
  }, [isJioTV, jioCatalog, playlistIndex, channel, dbCategoryChannels]);

  const currentIdx = categoryChannels.findIndex((c) => c.id === currentChannelId);
  const isFavorite = useMemo(
    () => (currentChannelId ? getFavoriteSet(favorites).has(currentChannelId) : false),
    [favorites, currentChannelId]
  );
  const assignedGroupCount = useCustomGroupStore((s) =>
    currentChannelId ? getGroupCountMap(s.groups)[currentChannelId] ?? 0 : 0
  );
  const currentEpg = jioRawId ? jioEpgByChannel[jioRawId] : undefined;
  const nowProgram = currentEpg?.programs?.[0] ?? null;

  const [activeNowProgram, setActiveNowProgram] = useState<EpgProgramItem | null>(null);
  const [activeNextProgram, setActiveNextProgram] = useState<EpgProgramItem | null>(null);

  useEffect(() => {
    if (!channel) {
      setActiveNowProgram(null);
      setActiveNextProgram(null);
      return;
    }
    let cancelled = false;
    epgService
      .getNowNext(channel)
      .then((res) => {
        if (cancelled) return;
        setActiveNowProgram(res?.now ?? null);
        setActiveNextProgram(res?.next ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setActiveNowProgram(null);
        setActiveNextProgram(null);
      });
    return () => {
      cancelled = true;
    };
  }, [channel]);

  // Boundary update when nowProgram expires
  useEffect(() => {
    if (!activeNowProgram?.endEpochMs) return;
    const now = Date.now();
    const delay = Math.max(1000, activeNowProgram.endEpochMs - now + 1000);
    if (delay > 86400000) return; // clamp 24h
    let cancelled = false;
    const timer = setTimeout(() => {
      if (channel) {
        epgService
          .getNowNext(channel)
          .then((res) => {
            if (cancelled) return;
            setActiveNowProgram(res?.now ?? null);
            setActiveNextProgram(res?.next ?? null);
          })
          .catch(() => {});
      }
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeNowProgram, channel]);

  const hideControlsWithDelay = useCallback(() => {
    if (controlsTimeout.current) {
      clearTimeout(controlsTimeout.current);
    }
    const delay = isTV ? 4500 : 3000;
    controlsTimeout.current = setTimeout(() => {
      setControlsVisible(false);
    }, delay);
  }, [isTV]);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    hideControlsWithDelay();
  }, [hideControlsWithDelay]);

  const switchToChannel = useCallback(
    (nextId: string) => {
      if (!nextId || nextId === currentChannelId) return;
      lastChannelIdRef.current = currentChannelId;
      isZapActionRef.current = true;
      needsReloadRef.current = false;
      setError(null);
      setJioErrorCode(null);
      setLoading(true);
      setCurrentChannelId(nextId);
      showControls();
    },
    [currentChannelId, showControls]
  );

  const playPreviousChannel = () => {
    if (categoryChannels.length === 0) return;
    const prevIdx = (currentIdx - 1 + categoryChannels.length) % categoryChannels.length;
    switchToChannel(categoryChannels[prevIdx].id);
  };

  const playNextChannel = () => {
    if (categoryChannels.length === 0) return;
    const nextIdx = (currentIdx + 1) % categoryChannels.length;
    switchToChannel(categoryChannels[nextIdx].id);
  };

  const handleLastChannel = () => {
    const prevId = lastChannelIdRef.current;
    if (prevId && prevId !== currentChannelId) {
      switchToChannel(prevId);
    }
  };

  const openFullGuide = useCallback(async () => {
    if (!fullGuideEnabled || isNavigatingToGuideRef.current) return;
    isNavigatingToGuideRef.current = true;
    setIsNavigatingToGuide(true);

    if (controlsTimeout.current) {
      clearTimeout(controlsTimeout.current);
      controlsTimeout.current = null;
    }
    if (guideTimerRef.current) {
      clearTimeout(guideTimerRef.current);
      guideTimerRef.current = null;
    }
    if (zapTimerRef.current) {
      clearTimeout(zapTimerRef.current);
      zapTimerRef.current = null;
    }
    if (bgUnloadTimerRef.current) {
      clearTimeout(bgUnloadTimerRef.current);
      bgUnloadTimerRef.current = null;
    }

    needsReloadRef.current = true;
    setStatus((prev: any) => ({ ...prev, isPlaying: false }));
    setGuideVisible(false);
    setTrackDrawerMode(null);
    setGroupModalVisible(false);

    if (Platform.OS !== "web") {
      getJioTVAdapter().setKeepScreenOn(false);
    }

    try {
      if (Platform.OS === "web") {
        const video = webVideoRef.current;
        try {
          video?.pause?.();
        } catch {
          // Ignore pause error
        }
        if (hlsRef.current) {
          try {
            hlsRef.current.destroy();
          } finally {
            hlsRef.current = null;
          }
        }
        if (video) {
          try {
            video.removeAttribute?.("src");
            video.load?.();
          } catch {
            // Ignore web video cleanup error
          }
        }
      } else if (isJioTV) {
        // stopPlayback() advances zapGeneration synchronously and posts exoPlayer.stop() to main Looper.
        await raceWithTimeout(
          getJioTVAdapter().stopPlayback().catch(() => {}),
          FULL_GUIDE_UNLOAD_TIMEOUT_MS
        );
      } else {
        const unloadPromise = (videoRef.current as any)?.unloadAsync?.();
        if (unloadPromise && typeof unloadPromise.then === "function") {
          await raceWithTimeout(unloadPromise, FULL_GUIDE_UNLOAD_TIMEOUT_MS);
        }
      }
    } finally {
      tvMemory.epgReleasePlaybackPreemption("player");
      if (isMountedRef.current) {
        router.replace("/guide");
      }
    }
  }, [fullGuideEnabled, isJioTV, router]);

  const openGuide = () => {
    if (guideVisible && fullGuideEnabled) {
      void openFullGuide();
      return;
    }
    setGuideVisible(true);
    const initialIdx =
      currentIdx >= 0
        ? currentIdx
        : categoryChannels.length === 0 && fullGuideEnabled
        ? -1
        : 0;
    setFocusedGuideIdx(initialIdx);
    showControls();
    if (guideTimerRef.current) clearTimeout(guideTimerRef.current);
    guideTimerRef.current = setTimeout(() => {
      guideTimerRef.current = null;
      if (initialIdx >= 0 && guideFlatListRef.current) {
        try {
          guideFlatListRef.current.scrollToIndex({
            index: initialIdx,
            animated: true,
            viewPosition: 0.5,
          });
        } catch {
          // Ignore
        }
      }
    }, 100);
  };

  const retryStream = () => {
    if (!channel) return;
    needsReloadRef.current = false;
    setError(null);
    setJioErrorCode(null);
    setLoading(true);
    if (isJioTV && jioRawId) {
      if (Platform.OS === "web") {
        setLoading(false);
        return;
      }
      getJioTVAdapter()
        .tuneChannel(jioRawId)
        .catch((err) => {
          const code =
            err && typeof err === "object" && "code" in err
              ? (String((err as { code: unknown }).code) as JioErrorCode)
              : "JIO_PLAYBACK_ERROR";
          setJioErrorCode(code);
          setLoading(false);
        });
      return;
    }
    if (!activeStreamUrl) {
      setUrlRetryNonce((n) => n + 1);
      return;
    }
    if (Platform.OS === "web") {
      setRetryNonce((n) => n + 1);
    } else {
      const video = videoRef.current as any;
      if (!video || typeof video.loadAsync !== "function") {
        setError("Failed to load the stream. Please try again later.");
        setLoading(false);
        return;
      }
      const reload = () =>
        video.loadAsync({ uri: activeStreamUrl }, {}, true).catch(() => {
          setError("Failed to load the stream. Please try again later.");
          setLoading(false);
        });
      if (typeof video.unloadAsync === "function") {
        video.unloadAsync().catch(() => {}).finally(reload);
      } else {
        reload();
      }
    }
  };

  const togglePlayPause = async () => {
    if (!status.isPlaying && needsReloadRef.current) {
      retryStream();
      showControls();
      return;
    }
    if (isJioTV && Platform.OS !== "web") {
      const nextPlay = !status.isPlaying;
      const applied = getJioTVAdapter().setPlayWhenReady(nextPlay);
      setStatus({ isPlaying: nextPlay ? applied : false });
      showControls();
      return;
    }
    if (Platform.OS === "web") {
      const video = webVideoRef.current;
      if (video) {
        if (video.paused) {
          await video.play().catch(() => {});
          setStatus({ isPlaying: true });
        } else {
          video.pause();
          setStatus({ isPlaying: false });
        }
      }
    } else {
      if (status.isPlaying) {
        await videoRef.current?.pauseAsync().catch(() => {});
      } else {
        await videoRef.current?.playAsync().catch(() => {});
      }
    }
    showControls();
  };

  const ensurePlaying = async () => {
    if (needsReloadRef.current) {
      retryStream();
      showControls();
      return;
    }
    if (isJioTV && Platform.OS !== "web") {
      const applied = getJioTVAdapter().setPlayWhenReady(true);
      setStatus({ isPlaying: applied });
      showControls();
      return;
    }
    if (Platform.OS === "web") {
      const video = webVideoRef.current;
      if (video && video.paused) {
        await video.play().catch(() => {});
        setStatus({ isPlaying: true });
      }
    } else if (!status.isPlaying) {
      await videoRef.current?.playAsync().catch(() => {});
    }
    showControls();
  };

  const ensurePaused = async () => {
    if (isJioTV && Platform.OS !== "web") {
      getJioTVAdapter().setPlayWhenReady(false);
      setStatus({ isPlaying: false });
      showControls();
      return;
    }
    if (Platform.OS === "web") {
      const video = webVideoRef.current;
      if (video && !video.paused) {
        video.pause();
        setStatus({ isPlaying: false });
      }
    } else if (status.isPlaying) {
      await videoRef.current?.pauseAsync().catch(() => {});
    }
    showControls();
  };

  const toggleMute = async () => {
    const newMuted = !muted;
    setMuted(newMuted);
    if (isJioTV && Platform.OS !== "web") {
      getJioTVAdapter().setMuted(newMuted);
    } else if (Platform.OS === "web") {
      const video = webVideoRef.current;
      if (video) video.muted = newMuted;
    } else {
      await videoRef.current?.setIsMutedAsync(newMuted).catch(() => {});
    }
    showControls();
  };

  const handleBack = () => {
    router.back();
  };

  const handleFavoriteToggle = () => {
    if (currentChannelId) {
      toggleFavorite(currentChannelId);
      showControls();
    }
  };

  const openGroupModal = useCallback(() => {
    if (!channel) return;
    if (controlsTimeout.current) {
      clearTimeout(controlsTimeout.current);
      controlsTimeout.current = null;
    }
    setGuideVisible(false);
    setControlsVisible(true);
    setGroupModalVisible(true);
  }, [channel]);

  const closeGroupModal = useCallback(() => {
    setGroupModalVisible(false);
    showControls();
  }, [showControls]);

  const handleFullscreen = async () => {
    if (Platform.OS === "web") {
      const container = document.getElementById("video-container");
      if (container) {
        if (!document.fullscreenElement) {
          await container.requestFullscreen().catch(() => {});
          setIsFullscreen(true);
        } else {
          await document.exitFullscreen().catch(() => {});
          setIsFullscreen(false);
        }
      }
    } else {
      if (isFullscreen) {
        setIsFullscreen(false);
      } else if (videoRef.current) {
        await videoRef.current.presentFullscreenPlayer().catch(() => {});
        setIsFullscreen(true);
      }
    }
    showControls();
  };

  const activateFocusedHudControl = () => {
    const action = hudActions[hudFocusIdx];
    switch (action) {
      case "back":
        handleBack();
        break;
      case "play":
        togglePlayPause();
        break;
      case "mute":
        toggleMute();
        break;
      case "guide":
        openGuide();
        break;
      case "audio":
        if (isJioTV) setTrackDrawerMode("audio");
        break;
      case "quality":
        if (isJioTV) setTrackDrawerMode("quality");
        break;
      case "favorite":
        handleFavoriteToggle();
        break;
      case "groups":
        openGroupModal();
        break;
      case "fullscreen":
        handleFullscreen();
        break;
      case "full-guide":
        void openFullGuide();
        break;
    }
  };

  // Push/pop "player-guide" onto the global focus scope stack while guide drawer is visible
  useEffect(() => {
    if (!guideVisible) return undefined;
    pushFocusScope(PLAYER_GUIDE_SCOPE_ID);
    return () => {
      popFocusScope(PLAYER_GUIDE_SCOPE_ID);
    };
  }, [guideVisible, pushFocusScope, popFocusScope]);

  // Single unified TV remote handler (gated on topScope === undefined or "player-guide")
  useTVRemoteControl({
    active:
      isScreenFocused &&
      !isNavigatingToGuide &&
      (topScope === undefined || topScope === PLAYER_GUIDE_SCOPE_ID) &&
      !trackDrawerMode &&
      !jioErrorCode &&
      !jioLoginVisible &&
      !groupModalVisible,
    onUp: () => {
      if (guideVisible) {
        const minIdx = fullGuideEnabled ? -1 : 0;
        if (focusedGuideIdx > minIdx) {
          const nextIdx = focusedGuideIdx - 1;
          setFocusedGuideIdx(nextIdx);
          if (nextIdx >= 0) {
            try {
              guideFlatListRef.current?.scrollToIndex({
                index: nextIdx,
                animated: true,
                viewPosition: 0.5,
              });
            } catch {
              // Ignore
            }
          }
        }
      } else {
        playPreviousChannel();
      }
    },
    onDown: () => {
      if (guideVisible) {
        if (focusedGuideIdx === -1 && categoryChannels.length > 0) {
          setFocusedGuideIdx(0);
          try {
            guideFlatListRef.current?.scrollToIndex({
              index: 0,
              animated: true,
              viewPosition: 0.5,
            });
          } catch {
            // Ignore
          }
        } else if (focusedGuideIdx < categoryChannels.length - 1) {
          const nextIdx = focusedGuideIdx + 1;
          setFocusedGuideIdx(nextIdx);
          try {
            guideFlatListRef.current?.scrollToIndex({
              index: nextIdx,
              animated: true,
              viewPosition: 0.5,
            });
          } catch {
            // Ignore
          }
        }
      } else {
        playNextChannel();
      }
    },
    onLeft: () => {
      if (guideVisible || error) return;
      if (!controlsVisible) {
        openGuide();
      } else {
        setHudFocusIdx((idx) => Math.max(0, idx - 1));
        showControls();
      }
    },
    onRight: () => {
      if (error) return;
      if (guideVisible) {
        setGuideVisible(false);
        showControls();
      } else if (!controlsVisible) {
        setHudFocusIdx(playHudIdx);
        showControls();
      } else {
        setHudFocusIdx((idx) => Math.min(hudActions.length - 1, idx + 1));
        showControls();
      }
    },
    onSelect: () => {
      if (!channel) {
        handleBack();
      } else if (guideVisible) {
        if (focusedGuideIdx === -1 && fullGuideEnabled) {
          void openFullGuide();
          return;
        }
        const target = categoryChannels[focusedGuideIdx];
        if (target) {
          setGuideVisible(false);
          switchToChannel(target.id);
        }
      } else if (error) {
        retryStream();
      } else if (controlsVisible) {
        activateFocusedHudControl();
      } else {
        setHudFocusIdx(playHudIdx);
        showControls();
      }
    },
    onBack: () => {
      if (guideVisible) {
        setGuideVisible(false);
        showControls();
      } else if (controlsVisible && channel && !error) {
        if (controlsTimeout.current) clearTimeout(controlsTimeout.current);
        setControlsVisible(false);
      } else {
        handleBack();
      }
    },
    onGuide: openGuide,
    onLastChannel: handleLastChannel,
    onAudioTrack: () => {
      if (isJioTV) setTrackDrawerMode("audio");
    },
    onCaptions: () => {
      // Closed captions / subtitles are not supported in v1 JioTV; keep unrouted from Audio drawer.
    },
    onMenu: () => {
      if (isJioTV && !error && !jioErrorCode) {
        setTrackDrawerMode("quality");
      } else if (channel && !error && !jioErrorCode) {
        openGroupModal();
      }
    },
    onOptions: () => {
      if (channel && !error && !jioErrorCode) {
        openGroupModal();
      }
    },
    onInfo: () => {
      showControls();
      if (isJioTV && jioRawId) {
        jioLoadEpg(jioRawId, true);
      }
    },
    onPlayPause: togglePlayPause,
    onPlay: ensurePlaying,
    onPause: ensurePaused,
    onChannelUp: playNextChannel,
    onChannelDown: playPreviousChannel,
  });

  // JioTV native tune with 350ms zap debounce (0ms Zap OSD updates immediately via state).
  // Strictly gated & canceled when blurred or backgrounded so audio/focus never starts off-screen.
  useEffect(() => {
    if (
      !isJioTV ||
      !jioRawId ||
      Platform.OS === "web" ||
      !isScreenFocused ||
      !isForeground ||
      isNavigatingToGuide
    ) {
      if (zapTimerRef.current) {
        clearTimeout(zapTimerRef.current);
        zapTimerRef.current = null;
      }
      return undefined;
    }
    const adapter = getJioTVAdapter();
    if (!adapter.isAvailable) return undefined;
    let cancelled = false;

    if (zapTimerRef.current) {
      clearTimeout(zapTimerRef.current);
      zapTimerRef.current = null;
    }

    const doTune = () => {
      if (cancelled) return;
      adapter.setMuted(mutedRef.current);
      adapter
        .tuneChannel(jioRawId)
        .then(() => {
          if (cancelled) return;
          jioLoadEpg(jioRawId);
        })
        .catch((err) => {
          if (cancelled) return;
          const code =
            err && typeof err === "object" && "code" in err
              ? (String((err as { code: unknown }).code) as JioErrorCode)
              : "JIO_PLAYBACK_ERROR";
          setJioErrorCode(code);
          setLoading(false);
        });
    };

    const delay = isZapActionRef.current ? JIO_ZAP_DEBOUNCE_MS : 0;
    isZapActionRef.current = false;
    if (delay > 0) {
      zapTimerRef.current = setTimeout(doTune, delay);
    } else {
      doTune();
    }

    return () => {
      cancelled = true;
      if (zapTimerRef.current) {
        clearTimeout(zapTimerRef.current);
        zapTimerRef.current = null;
      }
    };
  }, [isJioTV, jioRawId, isScreenFocused, isForeground, isNavigatingToGuide, jioLoadEpg]);

  // Pause playback and release WakeLock whenever /player loses focus (e.g. /settings)
  useEffect(() => {
    if (isScreenFocused) return undefined;
    if (isJioTV && Platform.OS !== "web") {
      const adapter = getJioTVAdapter();
      adapter.setPlayWhenReady(false);
      adapter.setKeepScreenOn(false);
    } else if (Platform.OS === "web") {
      webVideoRef.current?.pause();
    } else {
      videoRef.current?.pauseAsync().catch(() => {});
      getJioTVAdapter().setKeepScreenOn(false);
    }
    setStatus((prev: any) => ({ ...prev, isPlaying: false }));
    return undefined;
  }, [isJioTV, isScreenFocused]);

  // FLAG_KEEP_SCREEN_ON for ALL active foreground, focused, error-free playback (JioTV & M3U)
  useEffect(() => {
    if (Platform.OS === "web") return undefined;
    const adapter = getJioTVAdapter();
    const keepOn = Boolean(
      isScreenFocused &&
        !isNavigatingToGuide &&
        status.isPlaying &&
        isForeground &&
        !error &&
        !jioErrorCode
    );
    adapter.setKeepScreenOn(keepOn);
    return () => {
      adapter.setKeepScreenOn(false);
    };
  }, [isScreenFocused, isNavigatingToGuide, status.isPlaying, isForeground, error, jioErrorCode]);

  // Pause playback automatically on background/inactive, clear WakeLock, and stop/unload after 30s
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      setAppState(nextState);
      if (nextState === "background" || nextState === "inactive") {
        if (isJioTV && Platform.OS !== "web") {
          const adapter = getJioTVAdapter();
          adapter.setPlayWhenReady(false);
          adapter.setKeepScreenOn(false);
        } else if (Platform.OS === "web") {
          webVideoRef.current?.pause();
        } else {
          videoRef.current?.pauseAsync().catch(() => {});
        }
        setStatus((prev: any) => ({ ...prev, isPlaying: false }));
        if (bgUnloadTimerRef.current) clearTimeout(bgUnloadTimerRef.current);
        bgUnloadTimerRef.current = setTimeout(() => {
          bgUnloadTimerRef.current = null;
          needsReloadRef.current = true;
          if (isJioTV && Platform.OS !== "web") {
            getJioTVAdapter().stopPlayback().catch(() => {});
          } else if (Platform.OS !== "web") {
            videoRef.current?.unloadAsync().catch(() => {});
          }
        }, BG_UNLOAD_DELAY_MS);
      } else if (nextState === "active") {
        if (bgUnloadTimerRef.current) {
          clearTimeout(bgUnloadTimerRef.current);
          bgUnloadTimerRef.current = null;
        }
      }
    });
    return () => {
      subscription?.remove?.();
      if (bgUnloadTimerRef.current) {
        clearTimeout(bgUnloadTimerRef.current);
        bgUnloadTimerRef.current = null;
      }
    };
  }, [isJioTV]);

  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", ({ window }) => {
      setDimensions(window);
    });
    return () => {
      subscription?.remove?.();
    };
  }, []);

  useEffect(() => {
    if (sanitizedRouteId) {
      setCurrentChannelId(sanitizedRouteId);
    } else if (id !== undefined) {
      setCurrentChannelId(undefined);
    }
  }, [id, sanitizedRouteId]);

  useEffect(() => {
    if (currentChannelId) {
      addToRecentlyWatched(currentChannelId, {
        name: channel?.name,
        logo: channel?.logo,
        source: isJioTV ? "jiotv" : "iptv",
      });
    }
    return () => {
      if (controlsTimeout.current) {
        clearTimeout(controlsTimeout.current);
      }
      if (guideTimerRef.current) {
        clearTimeout(guideTimerRef.current);
      }
    };
  }, [currentChannelId, channel?.name, channel?.logo, isJioTV, addToRecentlyWatched]);

  // HLS & Direct (MP4/HLS) playback setup for Web (never run for jiotv:// sentinel URLs)
  useEffect(() => {
    if (Platform.OS !== "web" || isJioTV || !activeStreamUrl || isNavigatingToGuide) return;

    const video = webVideoRef.current;
    if (!video) return;

    setLoading(true);
    setError(null);

    const playVideo = () => {
      video
        .play()
        .then(() => {
          setStatus({ isPlaying: true });
        })
        .catch(() => {
          video.muted = true;
          setMuted(true);
          video
            .play()
            .then(() => setStatus({ isPlaying: true }))
            .catch((err) => {
              console.warn("Autoplay blocked even when muted:", err);
            });
        });
    };

    const streamUrl = activeStreamUrl.replace(/[\r\n]/g, "").trim();
    const isM3U8 =
      streamUrl.toLowerCase().includes(".m3u8") || streamUrl.toLowerCase().includes("hls");

    if (!isM3U8) {
      video.src = streamUrl;
      const onLoaded = () => {
        setLoading(false);
        playVideo();
      };
      const onError = () => {
        setError("Failed to load the stream. Please try again later.");
        setLoading(false);
      };

      video.addEventListener("loadeddata", onLoaded);
      video.addEventListener("error", onError);

      return () => {
        video.removeEventListener("loadeddata", onLoaded);
        video.removeEventListener("error", onError);
      };
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = streamUrl;
      const onLoaded = () => {
        setLoading(false);
        playVideo();
      };
      const onError = () => {
        setError("Failed to load the stream. Please try again later.");
        setLoading(false);
      };

      video.addEventListener("loadedmetadata", onLoaded);
      video.addEventListener("error", onError);

      return () => {
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("error", onError);
      };
    } else {
      try {
        const HlsModule = require("hls.js");
        const Hls = HlsModule.default || HlsModule;
        if (!Hls || !Hls.isSupported()) {
          setError("HLS playback is not supported on this browser.");
          setLoading(false);
          return;
        }

        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }

        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true,
          backBufferLength: 20,
          maxBufferLength: 20,
          maxMaxBufferLength: 30,
        });

        hlsRef.current = hls;
        hls.loadSource(streamUrl);
        hls.attachMedia(video);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          setLoading(false);
          playVideo();
        });

        let retriedWithProxy = false;
        let networkRetryCount = 0;
        const MAX_NETWORK_RETRIES = 3;

        hls.on(Hls.Events.ERROR, (_event: any, data: any) => {
          if (data.fatal) {
            switch (data.type) {
              case Hls.ErrorTypes.NETWORK_ERROR:
                if (
                  !retriedWithProxy &&
                  Platform.OS === "web" &&
                  isSafeHttpUrl(streamUrl) &&
                  canUseCorsProxy(streamUrl) &&
                  !streamUrl.includes("allorigins")
                ) {
                  retriedWithProxy = true;
                  hls.loadSource(`https://corsproxy.io/?url=${encodeURIComponent(streamUrl)}`);
                } else if (networkRetryCount < MAX_NETWORK_RETRIES) {
                  networkRetryCount += 1;
                  hls.startLoad();
                } else {
                  setError("Failed to load the stream. Please try again later.");
                  setLoading(false);
                  hls.destroy();
                  if (hlsRef.current === hls) hlsRef.current = null;
                }
                break;
              case Hls.ErrorTypes.MEDIA_ERROR:
                hls.recoverMediaError();
                break;
              default:
                setError("Failed to load the stream. Please try again later.");
                setLoading(false);
                hls.destroy();
                if (hlsRef.current === hls) hlsRef.current = null;
                break;
            }
          }
        });
      } catch {
        setError("Failed to load the player modules.");
        setLoading(false);
      }
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [isJioTV, activeStreamUrl, retryNonce, isNavigatingToGuide]);

  const handlePlaybackStatusUpdate = (playbackStatus: any) => {
    setStatus(playbackStatus);
    if (playbackStatus.isLoaded) {
      setLoading(false);
      setError(null);
    } else if (playbackStatus.error) {
      setError("An error occurred while playing this stream.");
      setLoading(false);
    }
  };

  const handleError = () => {
    setError("Failed to load the stream. Please try again later.");
    setLoading(false);
  };

  const handleRecoveryAction = (action: RecoveryActionKey) => {
    const adapter = getJioTVAdapter();
    switch (action) {
      case "retry":
        retryStream();
        break;
      case "try-480p":
        adapter.selectVideoQuality(480);
        setSelectedQualityId("480");
        retryStream();
        break;
      case "next-channel":
        setJioErrorCode(null);
        playNextChannel();
        break;
      case "open-guide":
        setJioErrorCode(null);
        openGuide();
        break;
      case "sign-in":
        setJioErrorCode(null);
        if (currentChannelId) {
          setReturnToChannelId(currentChannelId);
        }
        setJioLoginVisible(true);
        break;
      case "switch-iptv":
        setJioErrorCode(null);
        setActiveSource("iptv");
        router.replace("/(tabs)/channels");
        break;
      case "open-settings":
        setJioErrorCode(null);
        router.push("/(tabs)/settings");
        break;
      case "back":
        setJioErrorCode(null);
        handleBack();
        break;
    }
  };

  const renderControlButton = (
    actionId: HudActionId,
    icon: React.ReactNode,
    onPress: () => void,
    accessibilityLabel: string,
    selected?: boolean
  ) => {
    const hudIdx = hudActions.indexOf(actionId);
    if (hudIdx < 0) return null;
    if (isTV) {
      return (
        <TVFocusable
          key={actionId}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityState={selected !== undefined ? { selected } : undefined}
          isSpatialFocused={controlsVisible && !guideVisible && !error && hudFocusIdx === hudIdx}
          style={styles.controlButton}
          focusedStyle={{ borderColor: colors.primary }}
          onPress={onPress}
        >
          {icon}
        </TVFocusable>
      );
    }

    return (
      <Pressable
        key={actionId}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={selected !== undefined ? { selected } : undefined}
        style={styles.controlButton}
        onPress={onPress}
      >
        {icon}
      </Pressable>
    );
  };

  const renderGuideItem = useCallback(
    ({ item, index }: { item: any; index: number }) => {
      const isCurrent = item.id === currentChannelId;
      const isSpatialFocused = guideVisible && focusedGuideIdx === index;
      return (
        <TVFocusable
          style={[
            styles.guideItem,
            isCurrent && { backgroundColor: "rgba(242, 185, 75, 0.18)" },
          ]}
          focusedStyle={{ borderColor: TV_COLORS.focusRing }}
          isSpatialFocused={isSpatialFocused}
          onPress={() => {
            setGuideVisible(false);
            switchToChannel(item.id);
          }}
        >
          <View style={styles.guideItemContent}>
            {item.logo ? (
              <Image
                source={{ uri: item.logo }}
                style={styles.guideItemLogo}
                contentFit="contain"
                transition={0}
                cachePolicy="memory-disk"
                allowDownscaling={true}
                recyclingKey={item.id}
              />
            ) : (
              <View style={styles.guideItemLogoPlaceholder}>
                <Text style={styles.guideItemPlaceholderText}>
                  {(item.name || "").substring(0, 2).toUpperCase()}
                </Text>
              </View>
            )}
            <View style={styles.guideItemTextContainer}>
              <Text
                style={[
                  styles.guideItemName,
                  isCurrent && { color: TV_COLORS.focusRing },
                ]}
                numberOfLines={1}
              >
                {item.name}
              </Text>
              <Text style={styles.guideItemSubtitle} numberOfLines={1}>
                {item.category || "Live TV"}
              </Text>
            </View>
          </View>
        </TVFocusable>
      );
    },
    [currentChannelId, guideVisible, focusedGuideIdx, isTV, colors.primary, switchToChannel]
  );

  // Honest unsupported card when opening a jiotv:// channel on Web
  if (isJioTV && Platform.OS === "web") {
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: colors.background, justifyContent: "center", alignItems: "center", padding: 24 },
        ]}
      >
        <Text style={[styles.errorTitle, { color: colors.text }]}>
          JioTV Playback Unavailable on Web
        </Text>
        <Text style={[styles.errorText, { color: colors.textSecondary, maxWidth: 480 }]}>
          JioTV streams require the native Android TV or Fire TV player with Widevine DRM support.
        </Text>
        <View style={{ flexDirection: "row", gap: 12 }}>
          <Pressable
            style={[styles.backButton, { backgroundColor: colors.primary }]}
            onPress={handleBack}
          >
            <Text style={[styles.backButtonText, { color: inverted }]}>Go Back</Text>
          </Pressable>
          <Pressable
            style={[styles.backButton, { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.primary }]}
            onPress={() => {
              setActiveSource("iptv");
              router.replace("/(tabs)/channels");
            }}
          >
            <Text style={[styles.backButtonText, { color: colors.text }]}>Switch to IPTV</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (!channel) {
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: colors.background, justifyContent: "center", alignItems: "center" },
        ]}
      >
        <Text style={[styles.errorText, { color: colors.text }]}>Channel not found</Text>
        {isTV ? (
          <TVFocusable
            isSpatialFocused={true}
            style={[styles.backButton, { backgroundColor: colors.primary }]}
            onPress={handleBack}
          >
            <Text style={[styles.backButtonText, { color: inverted }]}>Go Back</Text>
          </TVFocusable>
        ) : (
          <Pressable
            style={[styles.backButton, { backgroundColor: colors.primary }]}
            onPress={handleBack}
          >
            <Text style={[styles.backButtonText, { color: inverted }]}>Go Back</Text>
          </Pressable>
        )}
      </View>
    );
  }

  const videoContainerStyle =
    isTV || (isLarge && isLandscape)
      ? [styles.videoContainer, { width: "100%" as const, height: "100%" as const }]
      : styles.videoContainer;

  const JioNativePlayerView = isJioTV && Platform.OS !== "web" ? getJioTVNativePlayerView() : null;
  const streamUri = !isJioTV ? activeStreamUrl || channel?.url || "" : "";

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar hidden />

      <Pressable id="video-container" accessible={false} style={videoContainerStyle} onPress={showControls}>
        {isJioTV ? (
          JioNativePlayerView ? (
            <JioNativePlayerView
              channelId={jioRawId}
              isMuted={muted}
              isActive={isScreenFocused && isForeground && !isNavigatingToGuide}
              resizeMode="contain"
              onPlaybackState={(evt) => {
                setStatus({ isPlaying: evt.nativeEvent.isPlaying, state: evt.nativeEvent.state });
                if (evt.nativeEvent.state === "READY") {
                  setLoading(false);
                }
              }}
              onFirstFrame={() => {
                setLoading(false);
                setError(null);
              }}
              onTrackInfo={(evt) => {
                const audios: TrackOption[] = [
                  { id: "auto", label: "Auto", value: null },
                  ...evt.nativeEvent.audioTracks.map((t, i) => ({
                    id: t.language || `audio-${i}`,
                    label: t.label || t.language || `Track ${i + 1}`,
                    value: t.language || null,
                  })),
                ];
                const quals: TrackOption[] = [
                  { id: "auto", label: "Auto (Recommended)", value: 0 },
                  ...evt.nativeEvent.videoQualities.map((q, i) => {
                    const h = Number(q.height || 0);
                    return {
                      id: h > 0 ? String(h) : `q-${i}`,
                      label: String(q.label || (h > 0 ? `${h}p` : `Quality ${i + 1}`)),
                      value: h,
                    };
                  }),
                ];
                setAudioOptions(audios);
                setQualityOptions(quals);
              }}
              onError={(evt) => {
                setJioErrorCode(evt.nativeEvent.code || "JIO_PLAYBACK_ERROR");
                setLoading(false);
              }}
            />
          ) : (
            <View style={[styles.video, { justifyContent: "center", alignItems: "center", backgroundColor: "#000" }]}>
              <Text style={styles.errorTitle}>JioTV Player Unavailable</Text>
              <Text style={styles.errorText}>Native playback module is not loaded on this build.</Text>
            </View>
          )
        ) : Platform.OS === "web" ? (
          <video
            ref={webVideoRef}
            style={{
              width: "100%",
              height: "100%",
              backgroundColor: "#000",
              objectFit: "contain",
            }}
            playsInline
            muted={muted}
          />
        ) : streamUri ? (
          <Video
            ref={videoRef}
            style={styles.video}
            source={{ uri: streamUri }}
            resizeMode={ResizeMode.CONTAIN}
            shouldPlay={isScreenFocused && isForeground && !isNavigatingToGuide}
            isLooping={channel?.isLive === false}
            onPlaybackStatusUpdate={handlePlaybackStatusUpdate}
            onError={handleError}
            isMuted={muted}
            volume={1.0}
            useNativeControls={false}
          />
        ) : (
          <View style={styles.video} />
        )}

        {loading && (
          <View style={styles.loadingOverlay} accessibilityLiveRegion="polite">
            <CuteLoadingIndicator message="Tuning in to stream..." />
          </View>
        )}

        {error && (
          <View style={styles.errorOverlay} accessibilityLiveRegion="assertive">
            <Text style={{ fontSize: 36, marginBottom: 12 }}>😿</Text>
            <Text style={[styles.errorTitle, { fontSize: isTV ? 22 : 18 }]}>
              Cat got the signal?
            </Text>
            <Text style={[styles.errorText, { fontSize: isTV ? 16 : 14 }]}>
              {error || "Channel temporarily unavailable."}
            </Text>
            {isTV ? (
              <TVFocusable
                isSpatialFocused={true}
                style={[
                  styles.retryButton,
                  { backgroundColor: colors.primary, paddingHorizontal: 24, paddingVertical: 12 },
                ]}
                onPress={retryStream}
              >
                <Text style={[styles.retryButtonText, { color: inverted, fontSize: 16 }]}>
                  Retry
                </Text>
              </TVFocusable>
            ) : (
              <Pressable
                style={[styles.retryButton, { backgroundColor: colors.primary }]}
                onPress={retryStream}
              >
                <Text style={[styles.retryButtonText, { color: inverted }]}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}

        {controlsVisible && !guideVisible && !error && (
          <View style={styles.controlsContainer}>
            <LinearGradient
              colors={["rgba(16, 17, 22, 0.8)", "transparent"]}
              style={styles.topGradient}
            >
              <SafeAreaView
                edges={["top"]}
                style={[
                  styles.topControls,
                  isTV && { paddingHorizontal: OVERSCAN_X, paddingTop: OVERSCAN_Y },
                ]}
              >
                <Text
                  style={[styles.channelTitle, { fontSize: isTV ? 24 : isLarge ? 20 : 18 }]}
                  numberOfLines={1}
                >
                  {channel.name}
                </Text>
              </SafeAreaView>
            </LinearGradient>

            <LinearGradient
              colors={["transparent", "rgba(16, 17, 22, 0.94)"]}
              style={styles.bottomGradient}
            >
              <SafeAreaView
                edges={["bottom"]}
                style={[
                  styles.bottomControls,
                  isTV && { paddingHorizontal: OVERSCAN_X, paddingBottom: OVERSCAN_Y },
                ]}
              >
                <View style={styles.hudContainer}>
                  {channel.logo && (
                    <Image
                      source={{ uri: channel.logo }}
                      style={styles.hudLogo}
                      contentFit="contain"
                      cachePolicy="memory-disk"
                      allowDownscaling={true}
                    />
                  )}
                  <View style={styles.hudTextContainer}>
                    <View style={styles.hudTitleRow}>
                      <Text style={styles.hudTitle} numberOfLines={1}>
                        {channel.name}
                      </Text>
                      <View testID="live-badge" style={styles.resolutionBadge}>
                        <Text style={styles.resolutionText}>LIVE</Text>
                      </View>
                    </View>
                    <Text style={styles.epgText} numberOfLines={1}>
                      {activeNowProgram
                        ? `Now: ${activeNowProgram.title}${activeNextProgram ? ` • Next: ${activeNextProgram.title}` : ""}`
                        : isJioTV && nowProgram
                        ? `Now: ${nowProgram.title}`
                        : status.isPlaying
                        ? "Live Broadcast • Playing"
                        : "Live Broadcast • Paused"}
                    </Text>
                  </View>
                </View>

                <View style={styles.playbackControls}>
                  {renderControlButton(
                    "back",
                    <ArrowLeft size={24} color={colors.white} />,
                    handleBack,
                    "Go back"
                  )}

                  {renderControlButton(
                    "play",
                    status.isPlaying ? (
                      <Pause size={isTV ? 30 : 28} color={colors.white} />
                    ) : (
                      <Play size={isTV ? 30 : 28} color={colors.white} />
                    ),
                    togglePlayPause,
                    status.isPlaying ? "Pause playback" : "Play stream"
                  )}

                  {renderControlButton(
                    "mute",
                    muted ? (
                      <VolumeX size={isTV ? 26 : 24} color={colors.white} />
                    ) : (
                      <Volume2 size={isTV ? 26 : 24} color={colors.white} />
                    ),
                    toggleMute,
                    muted ? "Unmute audio" : "Mute audio",
                    muted
                  )}

                  {renderControlButton(
                    "guide",
                    <Menu size={isTV ? 26 : 24} color={colors.white} />,
                    openGuide,
                    "Open channel guide"
                  )}

                  {isJioTV &&
                    renderControlButton(
                      "audio",
                      <Languages size={isTV ? 26 : 24} color={colors.white} />,
                      () => setTrackDrawerMode("audio"),
                      "Select audio language"
                    )}

                  {isJioTV &&
                    renderControlButton(
                      "quality",
                      <SlidersHorizontal size={isTV ? 26 : 24} color={colors.white} />,
                      () => setTrackDrawerMode("quality"),
                      "Select video quality"
                    )}

                  {renderControlButton(
                    "favorite",
                    <Heart
                      size={isTV ? 26 : 24}
                      color={colors.white}
                      fill={isFavorite ? colors.accent || "#E85D75" : "none"}
                    />,
                    handleFavoriteToggle,
                    isFavorite ? "Remove from favorites" : "Add to favorites",
                    isFavorite
                  )}

                  {renderControlButton(
                    "groups",
                    <View style={styles.groupControlWrap}>
                      <FolderPlus
                        size={isTV ? 26 : 24}
                        color={assignedGroupCount > 0 ? colors.primary : colors.white}
                      />
                      {assignedGroupCount > 0 && (
                        <View
                          testID="player-groups-count-badge"
                          style={[styles.groupCountBadge, { backgroundColor: colors.primary }]}
                        >
                          <Text style={[styles.groupCountBadgeText, { color: inverted }]}>
                            {assignedGroupCount}
                          </Text>
                        </View>
                      )}
                    </View>,
                    openGroupModal,
                    assignedGroupCount > 0
                      ? `Manage custom groups (${assignedGroupCount})`
                      : "Add to custom groups",
                    assignedGroupCount > 0
                  )}

                  <View style={styles.spacer} />

                  {renderControlButton(
                    "fullscreen",
                    isFullscreen ? (
                      <Minimize2 size={isTV ? 26 : 24} color={colors.white} />
                    ) : (
                      <Maximize2 size={isTV ? 26 : 24} color={colors.white} />
                    ),
                    handleFullscreen,
                    isFullscreen ? "Exit fullscreen" : "Enter fullscreen",
                    isFullscreen
                  )}

                  {fullGuideEnabled &&
                    renderControlButton(
                      "full-guide",
                      <Calendar size={isTV ? 26 : 24} color={colors.white} />,
                      () => void openFullGuide(),
                      "Open full TV guide"
                    )}
                </View>
              </SafeAreaView>
            </LinearGradient>
          </View>
        )}

        {guideVisible && (
          <View
            style={[
              styles.guideContainer,
              isTV && {
                paddingLeft: OVERSCAN_X,
                paddingTop: OVERSCAN_Y,
                paddingBottom: OVERSCAN_Y,
              },
            ]}
          >
            <Text style={styles.guideTitle}>Channel Guide</Text>
            {fullGuideEnabled && (
              <TVFocusable
                testID="player-full-guide-button"
                accessibilityRole="button"
                accessibilityLabel="Open full TV guide"
                accessibilityState={{ selected: guideVisible && focusedGuideIdx === -1 }}
                isSpatialFocused={guideVisible && focusedGuideIdx === -1}
                style={styles.fullGuideButton}
                focusedStyle={{ borderColor: TV_COLORS.focusRing }}
                onPress={() => void openFullGuide()}
              >
                <Calendar size={18} color={TV_COLORS.focusRing} style={{ marginRight: 8 }} />
                <Text style={styles.fullGuideButtonText}>Full Guide</Text>
              </TVFocusable>
            )}
            <FlatList
              ref={guideFlatListRef}
              data={categoryChannels}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
              initialNumToRender={12}
              maxToRenderPerBatch={10}
              windowSize={5}
              removeClippedSubviews={false}
              getItemLayout={(_data, index) => ({
                length: GUIDE_ITEM_HEIGHT,
                offset: GUIDE_ITEM_HEIGHT * index,
                index,
              })}
              onScrollToIndexFailed={({ index }) => {
                guideFlatListRef.current?.scrollToOffset({
                  offset: Math.max(0, index * GUIDE_ITEM_HEIGHT - 80),
                  animated: true,
                });
              }}
              renderItem={renderGuideItem}
              contentContainerStyle={styles.guideListContent}
            />
          </View>
        )}
      </Pressable>

      <JioTVTrackDrawer
        visible={trackDrawerMode !== null}
        mode={trackDrawerMode ?? "audio"}
        options={trackDrawerMode === "quality" ? qualityOptions : audioOptions}
        selectedId={trackDrawerMode === "quality" ? selectedQualityId : selectedAudioId}
        onSelect={(opt) => {
          const adapter = getJioTVAdapter();
          if (trackDrawerMode === "quality") {
            setSelectedQualityId(opt.id);
            adapter.selectVideoQuality(Number(opt.value) || 0);
          } else {
            setSelectedAudioId(opt.id);
            adapter.selectAudioTrack(typeof opt.value === "string" ? opt.value : null);
          }
        }}
        onClose={() => setTrackDrawerMode(null)}
      />

      <JioTVErrorRecoveryModal
        visible={Boolean(jioErrorCode) && !jioLoginVisible}
        errorCode={jioErrorCode}
        onAction={handleRecoveryAction}
        onDismiss={() => setJioErrorCode(null)}
      />

      <JioTVLoginModal
        visible={jioLoginVisible}
        onSuccess={(returnId) => {
          setJioLoginVisible(false);
          if (returnId && returnId !== currentChannelId) {
            isZapActionRef.current = false;
            setError(null);
            setJioErrorCode(null);
            setLoading(true);
            setCurrentChannelId(returnId);
          } else {
            retryStream();
          }
        }}
        onCancel={() => setJioLoginVisible(false)}
      />

      <AddToGroupModal
        visible={groupModalVisible}
        channel={channel ?? null}
        onClose={closeGroupModal}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  videoContainer: {
    flex: 1,
    justifyContent: "center",
    backgroundColor: "#000",
  },
  video: {
    flex: 1,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.75)",
    padding: 20,
  },
  errorText: {
    color: "#F3EFEA",
    fontSize: 16,
    textAlign: "center",
    marginBottom: 16,
  },
  retryButton: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
  },
  retryButtonText: {
    fontSize: 16,
    fontWeight: "700",
  },
  backButton: {
    marginTop: 16,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
  },
  backButtonText: {
    fontSize: 16,
    fontWeight: "700",
  },
  controlsContainer: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "space-between",
  },
  topGradient: {
    height: 72,
  },
  bottomGradient: {
    height: 165,
    justifyContent: "flex-end",
  },
  topControls: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 6,
  },
  channelTitle: {
    flex: 1,
    color: "#F3EFEA",
    fontSize: 18,
    fontWeight: "bold",
    marginHorizontal: 12,
  },
  bottomControls: {
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  playbackControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  controlButton: {
    padding: 8,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  groupControlWrap: {
    position: "relative",
    justifyContent: "center",
    alignItems: "center",
  },
  groupCountBadge: {
    position: "absolute",
    top: -6,
    right: -10,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 4,
    justifyContent: "center",
    alignItems: "center",
  },
  groupCountBadgeText: {
    fontSize: 14,
    lineHeight: 16,
    fontWeight: "800",
  },
  spacer: {
    flex: 1,
  },
  errorTitle: {
    color: "#F3EFEA",
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 8,
    textAlign: "center",
  },
  hudContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(26, 28, 36, 0.9)",
    borderRadius: 12,
    padding: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "rgba(243, 239, 234, 0.11)",
  },
  hudLogo: {
    width: 52,
    height: 38,
    marginRight: 14,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.1)",
  },
  hudTextContainer: {
    flex: 1,
  },
  hudTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 2,
  },
  hudTitle: {
    color: "#F3EFEA",
    fontSize: 16,
    fontWeight: "bold",
    flexShrink: 1,
  },
  resolutionBadge: {
    backgroundColor: "#F2B94B",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
    marginLeft: 10,
  },
  resolutionText: {
    color: "#101116",
    fontSize: 14,
    fontWeight: "bold",
  },
  epgText: {
    color: "#A8A29E",
    fontSize: 14,
    marginBottom: 2,
  },
  guideContainer: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 320,
    backgroundColor: "rgba(16, 17, 22, 0.96)",
    borderRightWidth: 1,
    borderRightColor: "rgba(243, 239, 234, 0.11)",
    paddingVertical: 16,
    paddingHorizontal: 14,
    zIndex: 200,
  },
  guideTitle: {
    color: "#F3EFEA",
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 14,
    paddingHorizontal: 6,
  },
  fullGuideButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(36, 39, 51, 0.95)",
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "rgba(243, 239, 234, 0.14)",
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  fullGuideButtonText: {
    color: "#F3EFEA",
    fontSize: 15,
    fontWeight: "600",
  },
  guideListContent: {
    paddingBottom: 20,
  },
  guideItem: {
    height: GUIDE_ITEM_HEIGHT - 4,
    justifyContent: "center",
    borderRadius: 10,
    marginVertical: 2,
    paddingHorizontal: 8,
  },
  guideItemContent: {
    flexDirection: "row",
    alignItems: "center",
  },
  guideItemLogo: {
    width: 38,
    height: 28,
    marginRight: 10,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.05)",
  },
  guideItemLogoPlaceholder: {
    width: 38,
    height: 28,
    marginRight: 10,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.1)",
    justifyContent: "center",
    alignItems: "center",
  },
  guideItemPlaceholderText: {
    color: "#F3EFEA",
    fontSize: 14,
    fontWeight: "bold",
  },
  guideItemTextContainer: {
    flex: 1,
    justifyContent: "center",
  },
  guideItemName: {
    color: "#F3EFEA",
    fontSize: 16,
    fontWeight: "500",
  },
  guideItemSubtitle: {
    color: "rgba(243, 239, 234, 0.6)",
    fontSize: 14,
    marginTop: 2,
  },
});
