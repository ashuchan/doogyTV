import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState, useRef, useCallback } from "react";
import { Platform, View, Text, StyleSheet, Pressable, AppState } from "react-native";
import { Image } from "expo-image";
import { Video, ResizeMode } from "expo-av";
import { ErrorBoundary } from "./error-boundary";
import { ThemeProvider } from "@/context/theme-context";
import { setupBackgroundFetch, stopBackgroundFetch } from "@/utils/background-fetch";
import { usePlaylistStore } from "@/store/playlist-store";
import { useJioTVStore } from "@/store/jio-tv-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { useTVRemoteControl } from "@/hooks/useTVRemoteControl";
import { isTVDevice, isGoogleTV } from "@/utils/tv-utils";
import { ModalPortalProvider } from "@/components/TVModalContainer";

if (typeof global === "undefined") {
  (globalThis as any).global = globalThis;
}

if (typeof globalThis.setImmediate === "undefined") {
  (globalThis as any).setImmediate = (fn: (...args: any[]) => void, ...args: any[]) =>
    setTimeout(() => fn(...args), 0);
  (globalThis as any).clearImmediate = (id: any) => clearTimeout(id);
}

if (typeof globalThis.URLSearchParams === "undefined") {
  class URLSearchParamsPolyfill {
    private params: [string, string][] = [];
    constructor(init?: any) {
      if (Array.isArray(init)) {
        this.params = init;
      }
    }
    get(name: string) {
      return (this.params.find((p) => p[0] === name) || [])[1] || null;
    }
    getAll(name: string) {
      return this.params.filter((p) => p[0] === name).map((p) => p[1]);
    }
    has(name: string) {
      return this.params.some((p) => p[0] === name);
    }
    set(name: string, value: string) {
      this.params = this.params.filter((p) => p[0] !== name);
      this.params.push([name, value]);
    }
    append(name: string, value: string) {
      this.params.push([name, value]);
    }
    delete(name: string) {
      this.params = this.params.filter((p) => p[0] !== name);
    }
    toString() {
      return this.params
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join("&");
    }
  }
  (globalThis as any).URLSearchParams = URLSearchParamsPolyfill;
}

export const unstable_settings = {
  initialRouteName: "(tabs)",
};

if (Platform.OS !== "web") {
  SplashScreen.preventAutoHideAsync().catch(() => {});
}

const introVideoAsset = require("../assets/intro.mp4");

export default function RootLayout() {
  const playlists = usePlaylistStore((s) => s.playlists);
  const loading = usePlaylistStore((s) => s.loading);
  const pushFocusScope = useTVNavigationStore((s) => s.pushFocusScope);
  const popFocusScope = useTVNavigationStore((s) => s.popFocusScope);

  const [videoFinished, setVideoFinished] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const videoRef = useRef<Video>(null);

  useEffect(() => {
    setupBackgroundFetch();
    if (Platform.OS !== "web") {
      SplashScreen.hideAsync().catch(() => {});
      try {
        useJioTVStore.getState().refreshStatus();
      } catch {
        // Native module may be absent in tests or legacy builds
      }
    } else if (typeof document !== "undefined") {
      const styleId = "doggytv-remove-browser-outline";
      if (!document.getElementById(styleId)) {
        const style = document.createElement("style");
        style.id = styleId;
        style.textContent = `
          *, *:focus, *:focus-visible, [tabindex]:focus, [tabindex]:focus-visible, button:focus, div:focus {
            outline: none !important;
            outline-style: none !important;
            outline-width: 0 !important;
            box-shadow: none !important;
            -webkit-tap-highlight-color: transparent !important;
          }
        `;
        document.head.appendChild(style);
      }
    }
    return () => {
      stopBackgroundFetch?.();
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return undefined;
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background") {
        Image.clearMemoryCache?.()?.catch?.(() => {});
      }
    });
    return () => {
      sub.remove();
    };
  }, []);

  useEffect(() => {
    const hasChannels = playlists.some(
      (p) => Array.isArray(p?.channels) && p.channels.length > 0
    );
    if (hasChannels || (playlists.length > 0 && !loading)) {
      setDataLoaded(true);
    }
  }, [playlists, loading]);

  // Fallback timer to prevent getting stuck if playlists fail or take too long
  useEffect(() => {
    const timer = setTimeout(() => {
      setDataLoaded(true);
    }, 8000);
    return () => clearTimeout(timer);
  }, []);

  const unloadIntroVideo = useCallback(() => {
    const video = videoRef.current as any;
    if (video && typeof video.unloadAsync === "function") {
      video.unloadAsync().catch(() => {});
    }
  }, []);

  const skipIntro = useCallback(() => {
    unloadIntroVideo();
    setSkipped(true);
    setVideoFinished(true);
  }, [unloadIntroVideo]);

  const isTV = isTVDevice() || isGoogleTV();
  const showIntroActive = !skipped && (!videoFinished || !dataLoaded);

  // Release intro MediaCodec decoder immediately when splash closes or unmounts
  useEffect(() => {
    if (!showIntroActive) {
      unloadIntroVideo();
    }
    return () => {
      unloadIntroVideo();
    };
  }, [showIntroActive, unloadIntroVideo]);

  // Lock background screen focus while the intro splash is visible
  useEffect(() => {
    if (showIntroActive) {
      pushFocusScope("intro-splash");
      return () => {
        popFocusScope("intro-splash");
      };
    }
    return undefined;
  }, [showIntroActive, pushFocusScope, popFocusScope]);

  // Allow instant skip on TV with any D-pad, Select, or Back key even while loading
  useTVRemoteControl({
    active: showIntroActive,
    onUp: skipIntro,
    onDown: skipIntro,
    onLeft: skipIntro,
    onRight: skipIntro,
    onSelect: skipIntro,
    onBack: skipIntro,
  });

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ModalPortalProvider>
          <View style={styles.rootContainer}>
            {/* Main App Navigation Stack - mounted in background */}
            <RootLayoutNav />

            {/* Intro Video Overlay */}
            {showIntroActive && (
              <Pressable
                testID="intro-splash-overlay"
                style={styles.introContainer}
                onPress={skipIntro}
              >
                {Platform.OS === "web" ? (
                  <video
                    src={introVideoAsset}
                    autoPlay
                    muted
                    playsInline
                    loop={!dataLoaded}
                    style={{
                      position: "absolute",
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                    }}
                    onEnded={() => {
                      if (dataLoaded) {
                        setVideoFinished(true);
                      }
                    }}
                    onError={skipIntro}
                  />
                ) : (
                  <Video
                    ref={videoRef}
                    source={introVideoAsset}
                    style={StyleSheet.absoluteFill}
                    resizeMode={ResizeMode.COVER}
                    shouldPlay
                    isMuted={false}
                    isLooping={!dataLoaded}
                    onPlaybackStatusUpdate={(status: any) => {
                      if (status?.didJustFinish && dataLoaded) {
                        unloadIntroVideo();
                        setVideoFinished(true);
                      }
                    }}
                    onError={skipIntro}
                  />
                )}
                <View style={styles.skipButton}>
                  <Text style={styles.skipText}>
                    {isTV ? "Press any button to skip" : "Press anywhere to skip"}
                  </Text>
                </View>
              </Pressable>
            )}
          </View>
        </ModalPortalProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  rootContainer: {
    flex: 1,
    backgroundColor: "#101116",
  },
  introContainer: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#101116",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 9999,
  },
  skipButton: {
    position: "absolute",
    bottom: 40,
    right: 40,
    backgroundColor: "rgba(16, 17, 22, 0.78)",
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(243, 239, 234, 0.2)",
  },
  skipText: {
    color: "#F3EFEA",
    fontSize: 14,
    fontWeight: "600",
  },
});

function RootLayoutNav() {
  const isTV = isTVDevice() || isGoogleTV();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: "#101116" },
        headerTintColor: "#F3EFEA",
        contentStyle: { backgroundColor: "#101116" },
        headerBackVisible: !isTV,
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="player" options={{ headerShown: false, presentation: "fullScreenModal" }} />
      <Stack.Screen name="settings/add-playlist" options={{ title: "Add Playlist" }} />
      <Stack.Screen name="settings/about" options={{ title: "About" }} />
      <Stack.Screen name="settings/update-settings" options={{ title: "Update Settings" }} />
    </Stack>
  );
}
