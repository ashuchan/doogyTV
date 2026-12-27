import { useEffect, useRef } from "react";
import { Platform, DeviceEventEmitter, BackHandler } from "react-native";

interface RemoteControlConfig {
  onUp?: () => void;
  onDown?: () => void;
  onLeft?: () => void;
  onRight?: () => void;
  onSelect?: () => void;
  onBack?: () => void;
  onMenu?: () => void;
  onOptions?: () => void;
  onPlayPause?: () => void;
  onPlay?: () => void;
  onPause?: () => void;
  onRewind?: () => void;
  onFastForward?: () => void;
  onChannelUp?: () => void;
  onChannelDown?: () => void;
  active?: boolean;
}

export function useTVRemoteControl({
  onUp,
  onDown,
  onLeft,
  onRight,
  onSelect,
  onBack,
  onMenu,
  onOptions,
  onPlayPause,
  onPlay,
  onPause,
  onRewind,
  onFastForward,
  onChannelUp,
  onChannelDown,
  active = true,
}: RemoteControlConfig) {
  const handlersRef = useRef({
    onUp,
    onDown,
    onLeft,
    onRight,
    onSelect,
    onBack,
    onMenu,
    onOptions,
    onPlayPause,
    onPlay,
    onPause,
    onRewind,
    onFastForward,
    onChannelUp,
    onChannelDown,
  });

  handlersRef.current = {
    onUp,
    onDown,
    onLeft,
    onRight,
    onSelect,
    onBack,
    onMenu,
    onOptions,
    onPlayPause,
    onPlay,
    onPause,
    onRewind,
    onFastForward,
    onChannelUp,
    onChannelDown,
  };

  const hasBackHandler = Boolean(onBack);

  useEffect(() => {
    if (!active) return;

    if (Platform.OS === "web") {
      const handleKeyDown = (e: KeyboardEvent) => {
        const handlers = handlersRef.current;
        // Prevent key capture if typing into an input field
        const target = e.target as HTMLElement;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
          return;
        }

        switch (e.key) {
          case "ArrowUp":
            if (handlers.onUp) {
              e.preventDefault();
              handlers.onUp();
            }
            break;
          case "ArrowDown":
            if (handlers.onDown) {
              e.preventDefault();
              handlers.onDown();
            }
            break;
          case "ArrowLeft":
            if (handlers.onLeft) {
              e.preventDefault();
              handlers.onLeft();
            }
            break;
          case "ArrowRight":
            if (handlers.onRight) {
              e.preventDefault();
              handlers.onRight();
            }
            break;
          case "Enter":
          case " ":
          case "NumpadEnter":
          case "Select":
            if (handlers.onSelect) {
              e.preventDefault();
              handlers.onSelect();
            }
            break;
          case "Escape":
          case "Backspace":
            if (handlers.onBack) {
              e.preventDefault();
              handlers.onBack();
            }
            break;
          case "m":
          case "M":
          case "ContextMenu":
          case "F10":
            if (handlers.onMenu) {
              e.preventDefault();
              handlers.onMenu();
            } else if (handlers.onOptions) {
              e.preventDefault();
              handlers.onOptions();
            }
            break;
          case "o":
          case "O":
            if (handlers.onOptions) {
              e.preventDefault();
              handlers.onOptions();
            } else if (handlers.onMenu) {
              e.preventDefault();
              handlers.onMenu();
            }
            break;
        }
      };

      window.addEventListener("keydown", handleKeyDown);
      return () => {
        window.removeEventListener("keydown", handleKeyDown);
      };
    } else {
      // Native Android TV / Fire TV: Listen for key events emitted by
      // MainActivity.kt dispatchKeyEvent bridge via DeviceEventEmitter.
      const subscription = DeviceEventEmitter.addListener(
        "onTVKeyEvent",
        (evt: { eventType: string; keyCode: number }) => {
          if (!evt) return;
          const handlers = handlersRef.current;
          switch (evt.eventType) {
            case "up":
              handlers.onUp?.();
              break;
            case "down":
              handlers.onDown?.();
              break;
            case "left":
              handlers.onLeft?.();
              break;
            case "right":
              handlers.onRight?.();
              break;
            case "select":
              handlers.onSelect?.();
              break;
            case "back":
              handlers.onBack?.();
              break;
            case "menu":
            case "more":
            case "settings":
              if (handlers.onMenu) {
                handlers.onMenu();
              } else if (handlers.onOptions) {
                handlers.onOptions();
              }
              break;
            case "playPause":
              handlers.onPlayPause?.();
              break;
            case "play":
              handlers.onPlay?.();
              break;
            case "pause":
              handlers.onPause?.();
              break;
            case "rewind":
              handlers.onRewind?.();
              break;
            case "fastForward":
              handlers.onFastForward?.();
              break;
            case "channelUp":
              handlers.onChannelUp?.();
              break;
            case "channelDown":
              handlers.onChannelDown?.();
              break;
          }
        }
      );

      let backSub: { remove: () => void } | undefined;
      if (hasBackHandler && typeof BackHandler?.addEventListener === "function") {
        backSub = BackHandler.addEventListener("hardwareBackPress", () => {
          handlersRef.current.onBack?.();
          return true;
        });
      }

      return () => {
        subscription.remove();
        backSub?.remove();
      };
    }
  }, [active, hasBackHandler]);
}
