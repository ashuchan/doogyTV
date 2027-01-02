import { renderHook } from "@testing-library/react-native";
import { useTVRemoteControl } from "../useTVRemoteControl";
import { Platform, DeviceEventEmitter } from "react-native";

// Mock the window global for react-native environment
const mockAddEventListener = jest.fn();
const mockRemoveEventListener = jest.fn();

beforeAll(() => {
  global.window = {
    addEventListener: mockAddEventListener,
    removeEventListener: mockRemoveEventListener,
  } as any;
});

describe("useTVRemoteControl", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should setup keydown event listener on Web", () => {
    jest.replaceProperty(Platform, "OS", "web");

    const onUp = jest.fn();
    const onDown = jest.fn();
    const onLeft = jest.fn();
    const onRight = jest.fn();
    const onSelect = jest.fn();
    const onBack = jest.fn();

    const { unmount } = renderHook(() =>
      useTVRemoteControl({
        onUp,
        onDown,
        onLeft,
        onRight,
        onSelect,
        onBack,
        active: true,
      })
    );

    expect(mockAddEventListener).toHaveBeenCalledWith("keydown", expect.any(Function));
    const registeredCallback = mockAddEventListener.mock.calls[0][1];

    const keys = {
      ArrowUp: onUp,
      ArrowDown: onDown,
      ArrowLeft: onLeft,
      ArrowRight: onRight,
      Enter: onSelect,
      Escape: onBack,
    };

    Object.entries(keys).forEach(([key, callback]) => {
      const preventDefault = jest.fn();
      registeredCallback({ key, preventDefault });
      expect(callback).toHaveBeenCalled();
      expect(preventDefault).toHaveBeenCalled();
    });

    unmount();
    expect(mockRemoveEventListener).toHaveBeenCalledWith("keydown", expect.any(Function));
  });

  it("should not setup listeners when active is false", () => {
    jest.replaceProperty(Platform, "OS", "web");

    renderHook(() =>
      useTVRemoteControl({
        active: false,
      })
    );

    expect(mockAddEventListener).not.toHaveBeenCalled();
  });

  it("should setup DeviceEventEmitter listener on Native platforms and handle TV key events", () => {
    jest.replaceProperty(Platform, "OS", "android");

    const onUp = jest.fn();
    const onDown = jest.fn();
    const onLeft = jest.fn();
    const onRight = jest.fn();
    const onSelect = jest.fn();
    const onBack = jest.fn();
    const onMenu = jest.fn();

    // Spy on DeviceEventEmitter.addListener to capture the registered callback
    const mockRemove = jest.fn();
    const addListenerSpy = jest.spyOn(DeviceEventEmitter, "addListener").mockReturnValue({
      remove: mockRemove,
    } as any);

    const { unmount } = renderHook(() =>
      useTVRemoteControl({
        onUp,
        onDown,
        onLeft,
        onRight,
        onSelect,
        onBack,
        onMenu,
        active: true,
      })
    );

    expect(addListenerSpy).toHaveBeenCalledWith("onTVKeyEvent", expect.any(Function));
    const eventCallback = addListenerSpy.mock.calls[0][1];

    const nativeEvents = {
      up: onUp,
      down: onDown,
      left: onLeft,
      right: onRight,
      select: onSelect,
      back: onBack,
      menu: onMenu,
    };

    Object.entries(nativeEvents).forEach(([eventType, callback]) => {
      eventCallback({ eventType, keyCode: 0 });
      expect(callback).toHaveBeenCalled();
    });

    unmount();
    expect(mockRemove).toHaveBeenCalled();

    addListenerSpy.mockRestore();
  });

  it("should make onMenu and onOptions mutually exclusive on native menu events", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const mockRemove = jest.fn();
    const addListenerSpy = jest.spyOn(DeviceEventEmitter, "addListener").mockReturnValue({
      remove: mockRemove,
    } as any);

    const onMenu = jest.fn();
    const onOptions = jest.fn();
    renderHook(() =>
      useTVRemoteControl({ onMenu, onOptions, active: true })
    );

    const cb = addListenerSpy.mock.calls[0][1];
    cb({ eventType: "menu", keyCode: 82 });
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onOptions).not.toHaveBeenCalled();

    addListenerSpy.mockRestore();
  });

  it("should handle web menu/options/space/backspace keys and ignore input targets", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const onMenu = jest.fn();
    const onOptions = jest.fn();
    const onSelect = jest.fn();
    const onBack = jest.fn();
    const onRewind = jest.fn();
    const onFastForward = jest.fn();

    renderHook(() =>
      useTVRemoteControl({
        onMenu,
        onOptions,
        onSelect,
        onBack,
        onRewind,
        onFastForward,
        active: true,
      })
    );

    const cb = mockAddEventListener.mock.calls[0][1];
    // Input, textarea, select, and contentEditable elements should be ignored
    cb({ key: "ArrowUp", target: { tagName: "INPUT" }, preventDefault: jest.fn() });
    cb({ key: "[", target: { tagName: "SELECT" }, preventDefault: jest.fn() });
    cb({ key: "]", target: { tagName: "DIV", isContentEditable: true }, preventDefault: jest.fn() });
    // Browser modifier shortcuts should be ignored
    cb({ key: "[", ctrlKey: true, preventDefault: jest.fn() });
    cb({ key: "[", metaKey: true, preventDefault: jest.fn() });
    cb({ key: "]", altKey: true, preventDefault: jest.fn() });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onRewind).not.toHaveBeenCalled();
    expect(onFastForward).not.toHaveBeenCalled();

    const preventPrev = jest.fn();
    const preventNext = jest.fn();
    cb({ key: "m", preventDefault: jest.fn() });
    cb({ key: "o", preventDefault: jest.fn() });
    cb({ key: " ", preventDefault: jest.fn() });
    cb({ key: "Backspace", preventDefault: jest.fn() });
    cb({ key: "[", preventDefault: preventPrev });
    cb({ key: "]", preventDefault: preventNext });

    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onOptions).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onRewind).toHaveBeenCalledTimes(1);
    expect(onFastForward).toHaveBeenCalledTimes(1);
    expect(preventPrev).toHaveBeenCalledTimes(1);
    expect(preventNext).toHaveBeenCalledTimes(1);
  });

  it("should handle native media keys and onOptions fallback when onMenu is absent", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const addListenerSpy = jest.spyOn(DeviceEventEmitter, "addListener").mockReturnValue({
      remove: jest.fn(),
    } as any);

    const onOptions = jest.fn();
    const onPlayPause = jest.fn();
    const onRewind = jest.fn();
    const onFastForward = jest.fn();

    renderHook(() =>
      useTVRemoteControl({ onOptions, onPlayPause, onRewind, onFastForward, active: true })
    );

    const cb = addListenerSpy.mock.calls[0][1];
    cb({ eventType: "menu", keyCode: 82 });
    cb({ eventType: "playPause", keyCode: 85 });
    cb({ eventType: "rewind", keyCode: 89 });
    cb({ eventType: "fastForward", keyCode: 90 });

    expect(onOptions).toHaveBeenCalledTimes(1);
    expect(onPlayPause).toHaveBeenCalledTimes(1);
    expect(onRewind).toHaveBeenCalledTimes(1);
    expect(onFastForward).toHaveBeenCalledTimes(1);
    addListenerSpy.mockRestore();
  });

  it("should route native options event to onOptions and fall back to onMenu when onOptions is omitted", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const addListenerSpy = jest.spyOn(DeviceEventEmitter, "addListener").mockReturnValue({
      remove: jest.fn(),
    } as any);

    const onMenu = jest.fn();
    const onOptions = jest.fn();
    const { unmount } = renderHook(() =>
      useTVRemoteControl({ onMenu, onOptions, active: true })
    );
    addListenerSpy.mock.calls[0][1]({ eventType: "options", keyCode: 99 });
    expect(onOptions).toHaveBeenCalledTimes(1);
    expect(onMenu).not.toHaveBeenCalled();
    unmount();

    const onMenuOnly = jest.fn();
    renderHook(() => useTVRemoteControl({ onMenu: onMenuOnly, active: true }));
    addListenerSpy.mock.calls[1][1]({ eventType: "options", keyCode: 99 });
    expect(onMenuOnly).toHaveBeenCalledTimes(1);
    addListenerSpy.mockRestore();
  });

  it("should not re-subscribe DeviceEventEmitter when callbacks change identity", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const mockRemove = jest.fn();
    const addListenerSpy = jest.spyOn(DeviceEventEmitter, "addListener").mockReturnValue({
      remove: mockRemove,
    } as any);

    const firstOnUp = jest.fn();
    const secondOnUp = jest.fn();

    const { rerender, unmount } = renderHook(
      ({ onUp }: { onUp: () => void }) => useTVRemoteControl({ onUp, active: true }),
      { initialProps: { onUp: firstOnUp } }
    );

    expect(addListenerSpy).toHaveBeenCalledTimes(1);
    const eventCallback = addListenerSpy.mock.calls[0][1];

    rerender({ onUp: secondOnUp });
    expect(addListenerSpy).toHaveBeenCalledTimes(1);
    expect(mockRemove).not.toHaveBeenCalled();

    eventCallback({ eventType: "up", keyCode: 19 });
    expect(firstOnUp).not.toHaveBeenCalled();
    expect(secondOnUp).toHaveBeenCalledTimes(1);

    unmount();
    expect(mockRemove).toHaveBeenCalledTimes(1);
    addListenerSpy.mockRestore();
  });

  it("should register BackHandler listener on Android when onBack is provided", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const { BackHandler } = require("react-native");
    const mockBackRemove = jest.fn();
    const backSpy = jest.spyOn(BackHandler, "addEventListener").mockReturnValue({
      remove: mockBackRemove,
    } as any);
    const onBack = jest.fn();

    const { unmount } = renderHook(() =>
      useTVRemoteControl({ onBack, active: true })
    );

    expect(backSpy).toHaveBeenCalledWith("hardwareBackPress", expect.any(Function));
    const backCallback = backSpy.mock.calls[0][1] as () => boolean;
    const handled = backCallback();
    expect(handled).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);

    unmount();
    expect(mockBackRemove).toHaveBeenCalledTimes(1);
    backSpy.mockRestore();
  });

  it("handles new JioTV remote callbacks and info->menu fallback on native", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const addListenerSpy = jest.spyOn(DeviceEventEmitter, "addListener").mockReturnValue({
      remove: jest.fn(),
    } as any);

    const onInfo = jest.fn();
    const onMenu = jest.fn();
    const onOptions = jest.fn();
    const onPlay = jest.fn();
    const onPause = jest.fn();
    const onChannelUp = jest.fn();
    const onChannelDown = jest.fn();
    const onDigit = jest.fn();
    const onBackspace = jest.fn();
    const onAudioTrack = jest.fn();
    const onCaptions = jest.fn();
    const onGuide = jest.fn();
    const onLastChannel = jest.fn();

    const { rerender } = renderHook(
      (props: Record<string, any>) => useTVRemoteControl(props),
      {
        initialProps: {
          onInfo,
          onMenu,
          onOptions,
          onPlay,
          onPause,
          onChannelUp,
          onChannelDown,
          onDigit,
          onBackspace,
          onAudioTrack,
          onCaptions,
          onGuide,
          onLastChannel,
          active: true,
        } as Record<string, any>,
      }
    );

    const cb = addListenerSpy.mock.calls[0][1];
    cb({ eventType: "info", keyCode: 165 });
    cb({ eventType: "play", keyCode: 126 });
    cb({ eventType: "pause", keyCode: 127 });
    cb({ eventType: "channelUp", keyCode: 166 });
    cb({ eventType: "channelDown", keyCode: 167 });
    cb({ eventType: "digit", keyCode: 12, digit: 5 });
    cb({ eventType: "digit", keyCode: 7 }); // derived digit = 0
    cb({ eventType: "digit", keyCode: 99 }); // out of range ignored
    cb({ eventType: "backspace", keyCode: 67 });
    cb({ eventType: "audioTrack", keyCode: 222 });
    cb({ eventType: "captions", keyCode: 175 });
    cb({ eventType: "guide", keyCode: 172 });
    cb({ eventType: "lastChannel", keyCode: 229 });

    expect(onInfo).toHaveBeenCalledTimes(1);
    expect(onMenu).not.toHaveBeenCalled();
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onChannelUp).toHaveBeenCalledTimes(1);
    expect(onChannelDown).toHaveBeenCalledTimes(1);
    expect(onDigit).toHaveBeenNthCalledWith(1, 5);
    expect(onDigit).toHaveBeenNthCalledWith(2, 0);
    expect(onDigit).toHaveBeenCalledTimes(2);
    expect(onBackspace).toHaveBeenCalledTimes(1);
    expect(onAudioTrack).toHaveBeenCalledTimes(1);
    expect(onCaptions).toHaveBeenCalledTimes(1);
    expect(onGuide).toHaveBeenCalledTimes(1);
    expect(onLastChannel).toHaveBeenCalledTimes(1);

    // Fallback: info -> onMenu when onInfo is omitted, then info -> onOptions
    rerender({ onMenu, active: true });
    cb({ eventType: "info", keyCode: 165 });
    expect(onMenu).toHaveBeenCalledTimes(1);

    rerender({ onOptions, active: true });
    cb({ eventType: "info", keyCode: 165 });
    expect(onOptions).toHaveBeenCalledTimes(1);

    addListenerSpy.mockRestore();
  });

  it("handles web digit, backspace, info, and guide keys", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const onDigit = jest.fn();
    const onBackspace = jest.fn();
    const onBack = jest.fn();
    const onInfo = jest.fn();
    const onGuide = jest.fn();

    renderHook(() =>
      useTVRemoteControl({ onDigit, onBackspace, onBack, onInfo, onGuide, active: true })
    );

    const cb = mockAddEventListener.mock.calls[0][1];
    cb({ key: "7", preventDefault: jest.fn() });
    cb({ key: "Backspace", preventDefault: jest.fn() });
    cb({ key: "i", preventDefault: jest.fn() });
    cb({ key: "G", preventDefault: jest.fn() });

    expect(onDigit).toHaveBeenCalledWith(7);
    expect(onBackspace).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    expect(onInfo).toHaveBeenCalledTimes(1);
    expect(onGuide).toHaveBeenCalledTimes(1);
  });
});

