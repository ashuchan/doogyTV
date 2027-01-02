import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { tvMemory } from "@/modules/tv-memory";

// Keys for storing update settings
const LAST_UPDATE_CHECK_KEY = "last_update_check";
const UPDATE_INTERVAL_KEY = "update_interval";
export const LAST_EPG_UPDATE_CHECK_KEY = "last_epg_update_check";
export const DEFAULT_EPG_UPDATE_INTERVAL_HOURS = 4;

// Default update interval in minutes (6 hours)
export const DEFAULT_UPDATE_INTERVAL = 360;

// Update intervals in minutes for settings
export const UPDATE_INTERVALS = [
  { label: "1 hour", value: 60 },
  { label: "6 hours", value: 360 },
  { label: "12 hours", value: 720 },
  { label: "24 hours", value: 1440 },
  { label: "Manual only", value: 0 },
];

let pollIntervalId: ReturnType<typeof setInterval> | null = null;
let setupGeneration = 0;

export function stopBackgroundFetch(): void {
  setupGeneration += 1;
  if (pollIntervalId !== null) {
    clearInterval(pollIntervalId);
    pollIntervalId = null;
  }
}

export async function setupBackgroundFetch(): Promise<() => void> {
  if (Platform.OS === "web") {
    console.log("Background fetch not supported on web");
    return () => {};
  }

  // Clear any prior interval and invalidate in-flight setup calls so unmount or re-setup never leaks timers
  stopBackgroundFetch();
  const generation = setupGeneration;

  // Check if we need to update on app start
  await checkForUpdatesIfNeeded();
  await checkEpgUpdatesIfNeeded();

  // Bail out if stopped or superseded while awaiting the initial check
  if (generation !== setupGeneration) {
    return stopBackgroundFetch;
  }

  // Set up a periodic check
  // This is a simplified version since we can't use actual background fetch in Expo without ejecting
  pollIntervalId = setInterval(async () => {
    await checkForUpdatesIfNeeded();
    await checkEpgUpdatesIfNeeded();
  }, 15 * 60 * 1000); // Check every 15 minutes if an update is needed

  return stopBackgroundFetch;
}

export async function checkForUpdatesIfNeeded(): Promise<boolean> {
  try {
    // Get the last update time and interval setting
    const lastUpdateTimeStr = await AsyncStorage.getItem(LAST_UPDATE_CHECK_KEY);
    const updateIntervalStr = await AsyncStorage.getItem(UPDATE_INTERVAL_KEY);
    
    const lastUpdateTime = lastUpdateTimeStr ? parseInt(lastUpdateTimeStr) : 0;
    const updateInterval = updateIntervalStr 
      ? parseInt(updateIntervalStr) 
      : DEFAULT_UPDATE_INTERVAL;
    
    // If update interval is 0, only manual updates are allowed
    if (updateInterval === 0) {
      return false;
    }
    
    const now = Date.now();
    const minutesSinceLastUpdate = (now - lastUpdateTime) / (1000 * 60);
    
    // Check if it's time to update
    if (minutesSinceLastUpdate >= updateInterval) {
      return await performUpdate();
    }
    
    return false;
  } catch (error) {
    console.error("Error checking for updates:", error);
    return false;
  }
}

export async function performUpdate(): Promise<boolean> {
  try {
    const state = usePlaylistStore.getState();
    if (!state.diskCacheHydrated || usePlaylistStore.persist?.hasHydrated?.() === false) {
      return false;
    }
    const { fetchPlaylists, loading, isBackgroundSyncing } = state;
    if (loading || isBackgroundSyncing) {
      return false;
    }
    await fetchPlaylists();
    
    // Update the last check time
    await AsyncStorage.setItem(LAST_UPDATE_CHECK_KEY, Date.now().toString());
    return true;
  } catch (error) {
    console.error("Failed to update playlists:", error);
    return false;
  }
}

export async function getLastUpdateTime(): Promise<number> {
  try {
    const lastUpdateTimeStr = await AsyncStorage.getItem(LAST_UPDATE_CHECK_KEY);
    return lastUpdateTimeStr ? parseInt(lastUpdateTimeStr) : 0;
  } catch (error) {
    console.error("Error getting last update time:", error);
    return 0;
  }
}

export async function getUpdateInterval(): Promise<number> {
  try {
    const updateIntervalStr = await AsyncStorage.getItem(UPDATE_INTERVAL_KEY);
    return updateIntervalStr ? parseInt(updateIntervalStr) : DEFAULT_UPDATE_INTERVAL;
  } catch (error) {
    console.error("Error getting update interval:", error);
    return DEFAULT_UPDATE_INTERVAL;
  }
}

export async function setUpdateInterval(minutes: number): Promise<void> {
  try {
    await AsyncStorage.setItem(UPDATE_INTERVAL_KEY, minutes.toString());
  } catch (error) {
    console.error("Error setting update interval:", error);
  }
}

export async function checkEpgUpdatesIfNeeded(): Promise<boolean> {
  if (Platform.OS === "web") {
    return false;
  }
  if ((process.env as Record<string, string | undefined>)["EXPO_PUBLIC_IPTV_EPG_ENABLED"] === "false") {
    return false;
  }

  try {
    const playlistState = usePlaylistStore.getState();
    if (!playlistState.diskCacheHydrated || usePlaylistStore.persist?.hasHydrated?.() === false) {
      return false;
    }

    const navState = useTVNavigationStore.getState();
    if (navState.focusScopeStack && navState.focusScopeStack.includes("intro-splash")) {
      return false;
    }

    const epgMode = await tvMemory.epgGetMode();
    if (epgMode !== "auto") {
      return false;
    }

    if (tvMemory.epgIsPlaybackPreempted()) {
      return false;
    }

    const pressureTier = await tvMemory.getPressureTier();
    if (pressureTier !== "normal") {
      return false;
    }

    const lastCheckStr = await AsyncStorage.getItem(LAST_EPG_UPDATE_CHECK_KEY);
    const lastCheck = lastCheckStr ? parseInt(lastCheckStr, 10) : 0;
    const now = Date.now();
    const hoursSince = (now - lastCheck) / (1000 * 60 * 60);
    if (hoursSince < DEFAULT_EPG_UPDATE_INTERVAL_HOURS) {
      return false;
    }

    await tvMemory.epgSyncAll(false);
    await AsyncStorage.setItem(LAST_EPG_UPDATE_CHECK_KEY, now.toString());
    return true;
  } catch (error) {
    console.error("[BackgroundFetch] checkEpgUpdatesIfNeeded error:", error);
    return false;
  }
}