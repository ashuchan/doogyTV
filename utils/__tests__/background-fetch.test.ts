import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  setupBackgroundFetch,
  stopBackgroundFetch,
  checkForUpdatesIfNeeded,
  performUpdate,
  getLastUpdateTime,
  getUpdateInterval,
  setUpdateInterval,
  DEFAULT_UPDATE_INTERVAL,
  checkEpgUpdatesIfNeeded,
  LAST_EPG_UPDATE_CHECK_KEY,
} from "../background-fetch";
import { usePlaylistStore } from "@/store/playlist-store";
import { useTVNavigationStore } from "@/store/tv-navigation-store";
import { tvMemory } from "@/modules/tv-memory";

describe("background-fetch", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("skips setup on web", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    await setupBackgroundFetch();
    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  });

  it("runs initial check, clears prior interval on re-setup, and stops cleanly", async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue("0");
    const intervalSpy = jest.spyOn(global, "setInterval");
    const clearSpy = jest.spyOn(global, "clearInterval");
    usePlaylistStore.setState({ fetchPlaylists: jest.fn().mockResolvedValue(undefined) });

    const cleanup1 = await setupBackgroundFetch();
    expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), 15 * 60 * 1000);
    const cleanup2 = await setupBackgroundFetch();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    cleanup2();
    expect(clearSpy).toHaveBeenCalledTimes(2);
    cleanup1();
    stopBackgroundFetch();
  });

  it("does not schedule an interval if stopped while initial check is pending", async () => {
    let resolveStorage!: (value: string) => void;
    (AsyncStorage.getItem as jest.Mock)
      .mockImplementationOnce(
        () => new Promise<string>((resolve) => { resolveStorage = resolve; })
      )
      .mockResolvedValueOnce("0");
    const intervalSpy = jest.spyOn(global, "setInterval");

    const setupPromise = setupBackgroundFetch();
    stopBackgroundFetch();
    resolveStorage("0");
    const cleanup = await setupPromise;

    expect(intervalSpy).not.toHaveBeenCalled();
    cleanup();
    stopBackgroundFetch();
  });

  it("only schedules one interval when setupBackgroundFetch is called concurrently", async () => {
    const resolvers: Array<(value: string) => void> = [];
    (AsyncStorage.getItem as jest.Mock)
      .mockImplementationOnce(
        () => new Promise<string>((resolve) => { resolvers.push(resolve); })
      )
      .mockImplementationOnce(
        () => new Promise<string>((resolve) => { resolvers.push(resolve); })
      )
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("0");
    const intervalSpy = jest.spyOn(global, "setInterval");
    const clearSpy = jest.spyOn(global, "clearInterval");

    const first = setupBackgroundFetch();
    const second = setupBackgroundFetch();
    // Resolve the superseded call first, then the latest call
    resolvers[0]("0");
    resolvers[1]("0");
    const [cleanup1, cleanup2] = await Promise.all([first, second]);

    expect(intervalSpy).toHaveBeenCalledTimes(1);
    expect(clearSpy).not.toHaveBeenCalled();
    cleanup2();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    cleanup1();
    stopBackgroundFetch();
  });

  it("checkForUpdatesIfNeeded returns false for manual-only interval (0)", async () => {
    (AsyncStorage.getItem as jest.Mock)
      .mockResolvedValueOnce("0")
      .mockResolvedValueOnce("0");
    expect(await checkForUpdatesIfNeeded()).toBe(false);
  });

  it("checkForUpdatesIfNeeded skips update when recently checked", async () => {
    const recent = Date.now().toString();
    (AsyncStorage.getItem as jest.Mock)
      .mockResolvedValueOnce(recent)
      .mockResolvedValueOnce("360");
    expect(await checkForUpdatesIfNeeded()).toBe(false);
  });

  it("checkForUpdatesIfNeeded performs update when overdue and uses default interval", async () => {
    const fetchMock = jest.fn().mockResolvedValue(undefined);
    usePlaylistStore.setState({ fetchPlaylists: fetchMock });
    (AsyncStorage.getItem as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    expect(await checkForUpdatesIfNeeded()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(AsyncStorage.setItem).toHaveBeenCalledWith("last_update_check", expect.any(String));
  });

  it("checkForUpdatesIfNeeded returns false on storage error", async () => {
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error("boom"));
    expect(await checkForUpdatesIfNeeded()).toBe(false);
  });

  it("performUpdate returns false when fetchPlaylists throws", async () => {
    usePlaylistStore.setState({
      loading: false,
      isBackgroundSyncing: false,
      fetchPlaylists: jest.fn().mockRejectedValueOnce(new Error("net fail")),
    });
    expect(await performUpdate()).toBe(false);
  });

  it("performUpdate skips duplicate fetch when loading or isBackgroundSyncing is true", async () => {
    const fetchMock = jest.fn().mockResolvedValue(undefined);
    usePlaylistStore.setState({ loading: true, isBackgroundSyncing: false, fetchPlaylists: fetchMock });
    expect(await performUpdate()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    usePlaylistStore.setState({ loading: false, isBackgroundSyncing: true, fetchPlaylists: fetchMock });
    expect(await performUpdate()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    usePlaylistStore.setState({ loading: false, isBackgroundSyncing: false });
  });

  it("gets and sets lastUpdateTime and updateInterval with fallbacks", async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce("12345");
    expect(await getLastUpdateTime()).toBe(12345);
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(null);
    expect(await getLastUpdateTime()).toBe(0);
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error("err"));
    expect(await getLastUpdateTime()).toBe(0);

    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce("60");
    expect(await getUpdateInterval()).toBe(60);
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(null);
    expect(await getUpdateInterval()).toBe(DEFAULT_UPDATE_INTERVAL);
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error("err"));
    expect(await getUpdateInterval()).toBe(DEFAULT_UPDATE_INTERVAL);

    await setUpdateInterval(720);
    expect(AsyncStorage.setItem).toHaveBeenCalledWith("update_interval", "720");
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error("err"));
    await setUpdateInterval(120);
  });

  describe("checkEpgUpdatesIfNeeded", () => {
    beforeEach(() => {
      usePlaylistStore.setState({ diskCacheHydrated: true });
      useTVNavigationStore.setState({ focusScopeStack: [] });
      jest.spyOn(tvMemory, "epgGetMode").mockResolvedValue("auto");
      jest.spyOn(tvMemory, "epgIsPlaybackPreempted").mockReturnValue(false);
      jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("normal");
      jest.spyOn(tvMemory, "epgSyncAll").mockResolvedValue([]);
    });

    it("skips on web or when IPTV EPG is disabled", async () => {
      jest.replaceProperty(Platform, "OS", "web");
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);

      jest.replaceProperty(Platform, "OS", "android");
      const orig = process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED;
      try {
        process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = "false";
        expect(await checkEpgUpdatesIfNeeded()).toBe(false);
      } finally {
        process.env.EXPO_PUBLIC_IPTV_EPG_ENABLED = orig;
      }
    });

    it("skips while intro splash overlay is visible", async () => {
      useTVNavigationStore.setState({ focusScopeStack: ["intro-splash"] });
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);
    });

    it("skips when EPG mode is not auto", async () => {
      jest.spyOn(tvMemory, "epgGetMode").mockResolvedValue("manual");
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);
    });

    it("skips when playback preemption is active", async () => {
      jest.spyOn(tvMemory, "epgIsPlaybackPreempted").mockReturnValue(true);
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);
    });

    it("skips under critical or tight memory pressure", async () => {
      jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("tight");
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);

      jest.spyOn(tvMemory, "getPressureTier").mockResolvedValue("critical");
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);
    });

    it("skips if 4h cooldown has not elapsed", async () => {
      const now = Date.now();
      // Last checked 2 hours ago (< 4h)
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce((now - 2 * 3600 * 1000).toString());
      expect(await checkEpgUpdatesIfNeeded()).toBe(false);
    });

    it("syncs opportunistically when all conditions pass and records timestamp", async () => {
      const now = Date.now();
      // Last checked 5 hours ago (> 4h)
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce((now - 5 * 3600 * 1000).toString());

      const res = await checkEpgUpdatesIfNeeded();
      expect(res).toBe(true);
      expect(tvMemory.epgSyncAll).toHaveBeenCalledWith(false);
      expect(AsyncStorage.setItem).toHaveBeenCalledWith(
        LAST_EPG_UPDATE_CHECK_KEY,
        expect.any(String)
      );
    });
  });
});
