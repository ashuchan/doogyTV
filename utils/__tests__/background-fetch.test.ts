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
} from "../background-fetch";
import { usePlaylistStore } from "@/store/playlist-store";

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
});
