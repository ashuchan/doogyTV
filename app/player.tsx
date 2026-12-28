import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { AppState, StyleSheet, View, Text, Pressable, Platform, Dimensions, FlatList } from "react-native";
import { Video, ResizeMode } from "expo-av";
import { StatusBar } from "expo-status-bar";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "@/context/theme-context";
import { usePlaylistStore } from "@/store/playlist-store";
import { useFavoritesStore } from "@/store/favorites-store";
import { useRecentlyWatchedStore } from "@/store/recently-watched-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { canUseCorsProxy, isSafeHttpUrl } from "@/utils/m3u-parser";
import { sanitizePlayerRouteId } from "@/utils/deep-link-validator";
import {
  ArrowLeft,
  Heart,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Volume2,
  VolumeX,
  Menu,
} from "lucide-react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { isTVDevice, isLargeScreen, isGoogleTV, TV_SAFE_MARGIN_X, TV_SAFE_MARGIN_Y } from "@/utils/tv-utils";
import { TVFocusable } from "@/components/TVFocusable";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { CuteLoadingIndicator } from "@/components/CuteLoadingIndicator";

// HUD focus indices: 0=Back, 1=Play/Pause, 2=Mute, 3=Guide, 4=Favorite, 5=Fullscreen
const HUD_BACK = 0;
const HUD_PLAY_PAUSE = 1;
const HUD_MUTE = 2;
const HUD_GUIDE = 3;
const HUD_FAVORITE = 4;
const HUD_FULLSCREEN = 5;
const HUD_MAX_IDX = 5;
const GUIDE_ITEM_HEIGHT = 56;

export default function PlayerScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const sanitizedRouteId = useMemo(() => sanitizePlayerRouteId(id), [id]);
  const { colors } = useTheme();
  const playlists = usePlaylistStore((s) => s.playlists);
  const favorites = useFavoritesStore((s) => s.favorites);
  const toggleFavorite = useFavoritesStore((s) => s.toggleFavorite);
  const addToRecentlyWatched = useRecentlyWatchedStore((s) => s.addToRecentlyWatched);
  const focusScopeStackLength = useTVNavigationStore((s) => s.focusScopeStack.length);
  const isScreenFocused = useIsFocused();

  const videoRef = useRef<Video>(null);
  const webVideoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<any>(null);
  const guideFlatListRef = useRef<FlatList<any>>(null);
  const controlsTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const guideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [status, setStatus] = useState<any>({ isPlaying: true });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [guideVisible, setGuideVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dimensions, setDimensions] = useState(Dimensions.get("window"));
  const [currentChannelId, setCurrentChannelId] = useState<string | undefined>(sanitizedRouteId);
  const [focusedGuideIdx, setFocusedGuideIdx] = useState<number>(0);
  const [hudFocusIdx, setHudFocusIdx] = useState<number>(HUD_PLAY_PAUSE);
  const [retryNonce, setRetryNonce] = useState(0);

  const safePlaylists = useMemo(() => (Array.isArray(playlists) ? playlists : []), [playlists]);
  const allChannels = useMemo(
    () =>
      safePlaylists.flatMap((playlist) =>
        Array.isArray(playlist?.channels) ? playlist.channels : []
      ),
    [safePlaylists]
  );

  const channel = useMemo(
    () => allChannels.find((c) => c.id === currentChannelId),
    [allChannels, currentChannelId]
  );

  const categoryChannels = useMemo(
    () => (channel ? allChannels.filter((c) => c.category === channel.category) : []),
    [allChannels, channel]
  );

  const currentIdx = categoryChannels.findIndex((c) => c.id === currentChannelId);
  const isFavorite = favorites.includes(currentChannelId || "");
  const isTV = isTVDevice() || isGoogleTV();
  const isLarge = isLargeScreen();
  const isLandscape = dimensions.width > dimensions.height;
  const inverted = colors.textInverted || "#12131C";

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

  const playPreviousChannel = () => {
    if (categoryChannels.length === 0) return;
    const prevIdx = (currentIdx - 1 + categoryChannels.length) % categoryChannels.length;
    setError(null);
    setLoading(true);
    setCurrentChannelId(categoryChannels[prevIdx].id);
    showControls();
  };

  const playNextChannel = () => {
    if (categoryChannels.length === 0) return;
    const nextIdx = (currentIdx + 1) % categoryChannels.length;
    setError(null);
    setLoading(true);
    setCurrentChannelId(categoryChannels[nextIdx].id);
    showControls();
  };

  const openGuide = () => {
    setGuideVisible(true);
    const initialIdx = currentIdx >= 0 ? currentIdx : 0;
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
    setError(null);
    setLoading(true);
    if (Platform.OS === "web") {
      setRetryNonce((n) => n + 1);
    } else {
      const video = videoRef.current as any;
      const reload = () =>
        video?.loadAsync({ uri: channel.url }, {}, true).catch(() => {
          setError("Failed to load the stream. Please try again later.");
          setLoading(false);
        });
      if (video && typeof video.unloadAsync === "function") {
        video.unloadAsync().catch(() => {}).finally(reload);
      } else {
        reload();
      }
    }
  };

  const togglePlayPause = async () => {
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
    if (Platform.OS === "web") {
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
    switch (hudFocusIdx) {
      case HUD_BACK:
        handleBack();
        break;
      case HUD_PLAY_PAUSE:
        togglePlayPause();
        break;
      case HUD_MUTE:
        toggleMute();
        break;
      case HUD_GUIDE:
        openGuide();
        break;
      case HUD_FAVORITE:
        handleFavoriteToggle();
        break;
      case HUD_FULLSCREEN:
        handleFullscreen();
        break;
    }
  };

  const minHudIdx = isTV ? HUD_PLAY_PAUSE : HUD_BACK;

  // Single unified TV remote handler (gated on focus and modal scope stack)
  useTVRemoteControl({
    active: isScreenFocused && focusScopeStackLength === 0,
    onUp: () => {
      if (guideVisible) {
        if (focusedGuideIdx > 0) {
          const nextIdx = focusedGuideIdx - 1;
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
        playPreviousChannel();
      }
    },
    onDown: () => {
      if (guideVisible) {
        if (focusedGuideIdx < categoryChannels.length - 1) {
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
      if (guideVisible) return;
      if (!controlsVisible) {
        openGuide();
      } else {
        setHudFocusIdx((idx) => Math.max(minHudIdx, idx - 1));
        showControls();
      }
    },
    onRight: () => {
      if (guideVisible) {
        setGuideVisible(false);
        showControls();
      } else if (!controlsVisible) {
        setHudFocusIdx(HUD_PLAY_PAUSE);
        showControls();
      } else {
        setHudFocusIdx((idx) => Math.min(HUD_MAX_IDX, idx + 1));
        showControls();
      }
    },
    onSelect: () => {
      if (!channel) {
        handleBack();
      } else if (guideVisible) {
        const target = categoryChannels[focusedGuideIdx];
        if (target) {
          setError(null);
          setLoading(true);
          setCurrentChannelId(target.id);
          setGuideVisible(false);
          showControls();
        }
      } else if (error) {
        retryStream();
      } else if (controlsVisible) {
        activateFocusedHudControl();
      } else {
        setHudFocusIdx(HUD_PLAY_PAUSE);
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
    onPlayPause: togglePlayPause,
    onPlay: ensurePlaying,
    onPause: ensurePaused,
    onChannelUp: playNextChannel,
    onChannelDown: playPreviousChannel,
  });

  // Pause playback automatically when app moves to background/inactive
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background" || nextState === "inactive") {
        if (Platform.OS === "web") {
          webVideoRef.current?.pause();
        } else {
          videoRef.current?.pauseAsync().catch(() => {});
        }
        setStatus((prev: any) => ({ ...prev, isPlaying: false }));
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = Dimensions.addEventListener("change", ({ window }) => {
      setDimensions(window);
    });
    return () => subscription.remove();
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
      addToRecentlyWatched(currentChannelId);
    }
    return () => {
      if (controlsTimeout.current) {
        clearTimeout(controlsTimeout.current);
      }
      if (guideTimerRef.current) {
        clearTimeout(guideTimerRef.current);
      }
    };
  }, [currentChannelId, addToRecentlyWatched]);

  // HLS & Direct (MP4/HLS) playback setup for Web
  useEffect(() => {
    if (Platform.OS !== "web" || !channel?.url) return;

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

    const streamUrl = channel.url.replace(/[\r\n]/g, "").trim();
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
          backBufferLength: 90,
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
  }, [channel?.url, retryNonce]);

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

  const renderControlButton = (
    hudIdx: number,
    icon: React.ReactNode,
    onPress: () => void
  ) => {
    if (isTV) {
      return (
        <TVFocusable
          isSpatialFocused={controlsVisible && !guideVisible && hudFocusIdx === hudIdx}
          style={styles.controlButton}
          focusedStyle={{ borderColor: colors.primary }}
          onPress={onPress}
        >
          {icon}
        </TVFocusable>
      );
    }

    return (
      <Pressable style={styles.controlButton} onPress={onPress}>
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
            isCurrent && { backgroundColor: "rgba(255, 179, 56, 0.18)" },
          ]}
          focusedStyle={{ borderColor: colors.primary }}
          isSpatialFocused={isSpatialFocused}
          onPress={() => {
            setError(null);
            setLoading(true);
            setCurrentChannelId(item.id);
            setGuideVisible(false);
            showControls();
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
                recyclingKey={item.id}
              />
            ) : (
              <View style={styles.guideItemLogoPlaceholder}>
                <Text style={styles.guideItemPlaceholderText}>
                  {(item.name || "").substring(0, 2).toUpperCase()}
                </Text>
              </View>
            )}
            <Text
              style={[
                styles.guideItemName,
                isCurrent && { color: colors.primary },
              ]}
              numberOfLines={1}
            >
              {item.name}
            </Text>
          </View>
        </TVFocusable>
      );
    },
    [currentChannelId, guideVisible, focusedGuideIdx, colors.primary, showControls]
  );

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

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar hidden />

      <Pressable id="video-container" style={videoContainerStyle} onPress={showControls}>
        {Platform.OS === "web" ? (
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
        ) : (
          <Video
            ref={videoRef}
            style={styles.video}
            source={{ uri: channel.url }}
            resizeMode={ResizeMode.CONTAIN}
            shouldPlay
            isLooping={channel.isLive === false}
            onPlaybackStatusUpdate={handlePlaybackStatusUpdate}
            onError={handleError}
            isMuted={muted}
            useNativeControls={false}
          />
        )}

        {loading && (
          <View style={styles.loadingOverlay}>
            <CuteLoadingIndicator message="Tuning in to stream..." />
          </View>
        )}

        {error && (
          <View style={styles.errorOverlay}>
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

        {controlsVisible && !guideVisible && (
          <View style={styles.controlsContainer}>
            <LinearGradient
              colors={["rgba(18, 19, 28, 0.8)", "transparent"]}
              style={styles.topGradient}
            >
              <SafeAreaView
                edges={["top"]}
                style={[
                  styles.topControls,
                  isTV && { paddingHorizontal: TV_SAFE_MARGIN_X, paddingTop: TV_SAFE_MARGIN_Y },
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
              colors={["transparent", "rgba(18, 19, 28, 0.94)"]}
              style={styles.bottomGradient}
            >
              <SafeAreaView
                edges={["bottom"]}
                style={[
                  styles.bottomControls,
                  isTV && { paddingHorizontal: TV_SAFE_MARGIN_X, paddingBottom: TV_SAFE_MARGIN_Y },
                ]}
              >
                <View style={styles.hudContainer}>
                  {channel.logo && (
                    <Image
                      source={{ uri: channel.logo }}
                      style={styles.hudLogo}
                      contentFit="contain"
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
                    <Text style={styles.epgText}>
                      {status.isPlaying ? "Live Broadcast • Playing" : "Live Broadcast • Paused"}
                    </Text>
                  </View>
                </View>

                <View style={styles.playbackControls}>
                  {!isTV &&
                    renderControlButton(
                      HUD_BACK,
                      <ArrowLeft size={24} color={colors.white} />,
                      handleBack
                    )}

                  {renderControlButton(
                    HUD_PLAY_PAUSE,
                    status.isPlaying ? (
                      <Pause size={isTV ? 30 : 28} color={colors.white} />
                    ) : (
                      <Play size={isTV ? 30 : 28} color={colors.white} />
                    ),
                    togglePlayPause
                  )}

                  {renderControlButton(
                    HUD_MUTE,
                    muted ? (
                      <VolumeX size={isTV ? 26 : 24} color={colors.white} />
                    ) : (
                      <Volume2 size={isTV ? 26 : 24} color={colors.white} />
                    ),
                    toggleMute
                  )}

                  {renderControlButton(
                    HUD_GUIDE,
                    <Menu size={isTV ? 26 : 24} color={colors.white} />,
                    openGuide
                  )}

                  {renderControlButton(
                    HUD_FAVORITE,
                    <Heart
                      size={isTV ? 26 : 24}
                      color={colors.white}
                      fill={isFavorite ? colors.accent || "#D96B78" : "none"}
                    />,
                    handleFavoriteToggle
                  )}

                  <View style={styles.spacer} />

                  {renderControlButton(
                    HUD_FULLSCREEN,
                    isFullscreen ? (
                      <Minimize2 size={isTV ? 26 : 24} color={colors.white} />
                    ) : (
                      <Maximize2 size={isTV ? 26 : 24} color={colors.white} />
                    ),
                    handleFullscreen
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
                paddingLeft: TV_SAFE_MARGIN_X,
                paddingTop: TV_SAFE_MARGIN_Y,
                paddingBottom: TV_SAFE_MARGIN_Y,
              },
            ]}
          >
            <Text style={styles.guideTitle}>Channel Guide</Text>
            <FlatList
              ref={guideFlatListRef}
              data={categoryChannels}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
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
    color: "#E6E2DC",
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
    color: "#E6E2DC",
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
  spacer: {
    flex: 1,
  },
  errorTitle: {
    color: "#E6E2DC",
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 8,
    textAlign: "center",
  },
  hudContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(30, 31, 46, 0.88)",
    borderRadius: 12,
    padding: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "rgba(255, 248, 240, 0.08)",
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
    color: "#E6E2DC",
    fontSize: 16,
    fontWeight: "bold",
    flexShrink: 1,
  },
  resolutionBadge: {
    backgroundColor: "#E0A138",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
    marginLeft: 10,
  },
  resolutionText: {
    color: "#12131C",
    fontSize: 14,
    fontWeight: "bold",
  },
  epgText: {
    color: "#9D9791",
    fontSize: 14,
    marginBottom: 2,
  },
  guideContainer: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 320,
    backgroundColor: "rgba(18, 19, 28, 0.96)",
    borderRightWidth: 1,
    borderRightColor: "rgba(255, 248, 240, 0.08)",
    paddingVertical: 16,
    paddingHorizontal: 14,
    zIndex: 200,
  },
  guideTitle: {
    color: "#E6E2DC",
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 14,
    paddingHorizontal: 6,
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
    color: "#E6E2DC",
    fontSize: 14,
    fontWeight: "bold",
  },
  guideItemName: {
    color: "#E6E2DC",
    fontSize: 16,
    fontWeight: "500",
    flex: 1,
  },
});
