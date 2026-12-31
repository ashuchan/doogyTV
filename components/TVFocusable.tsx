import React, { useState, useRef, useImperativeHandle, useEffect } from "react";
import {
  AccessibilityRole,
  AccessibilityState,
  Pressable,
  StyleSheet,
  ViewStyle,
  StyleProp,
  Animated,
  Platform,
} from "react-native";
import { isTVDevice, isGoogleTV } from "@/utils/tv-utils";
import { useTheme } from "@/context/theme-context";

interface TVFocusableProps {
  children: React.ReactNode | ((state: { focused: boolean }) => React.ReactNode);
  style?: StyleProp<ViewStyle>;
  focusedStyle?: StyleProp<ViewStyle>;
  isDefault?: boolean;
  isSpatialFocused?: boolean;
  disabled?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
  onPress?: () => void;
  nextFocusDown?: number | null | undefined;
  nextFocusUp?: number | null | undefined;
  nextFocusLeft?: number | null | undefined;
  nextFocusRight?: number | null | undefined;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityRole?: AccessibilityRole;
  accessibilityState?: AccessibilityState;
}

interface FocusAnimatedContainerProps {
  isFocused: boolean;
  style?: StyleProp<ViewStyle>;
  focusedStyle?: StyleProp<ViewStyle>;
  disabled?: boolean;
  testID?: string;
  children: React.ReactNode;
}

const FocusAnimatedContainer = React.memo(function FocusAnimatedContainer({
  isFocused,
  style,
  focusedStyle,
  disabled,
  testID,
  children,
}: FocusAnimatedContainerProps) {
  const { colors } = useTheme();
  const focusBorderColor = colors.focus || colors.primary || "#F2B94B";
  const scaleAnim = useRef(new Animated.Value(isFocused ? 1.05 : 1.0)).current;
  const prevFocusedRef = useRef(isFocused);

  useEffect(() => {
    if (prevFocusedRef.current === isFocused) {
      return;
    }
    prevFocusedRef.current = isFocused;
    Animated.spring(scaleAnim, {
      toValue: isFocused ? 1.05 : 1.0,
      friction: 7,
      tension: 110,
      useNativeDriver: true,
    }).start();
  }, [isFocused, scaleAnim]);

  const animatedContainerStyle = React.useMemo(
    () => ({
      transform: [{ scale: scaleAnim }],
    }),
    [scaleAnim]
  );

  const activeBorderStyle = React.useMemo(
    () => ({ borderColor: focusBorderColor }),
    [focusBorderColor]
  );

  return (
    <Animated.View
      testID={testID ? `${testID}-container` : undefined}
      style={[
        styles.container,
        style,
        animatedContainerStyle,
        isFocused && styles.activeFocusedContainer,
        isFocused && activeBorderStyle,
        isFocused && focusedStyle,
        disabled && { opacity: 0.5 },
      ]}
    >
      {children}
    </Animated.View>
  );
});

function splitFlexStyle(style: StyleProp<ViewStyle>): {
  outerFlexStyle?: ViewStyle;
  innerStyle: StyleProp<ViewStyle>;
} {
  const flat = StyleSheet.flatten(style);
  if (!flat) return { innerStyle: style };
  const outer: ViewStyle = {};
  const rest: Record<string, any> = { ...flat };
  if (flat.flex !== undefined) {
    outer.flex = flat.flex;
    delete rest.flex;
  }
  if (flat.flexGrow !== undefined) {
    outer.flexGrow = flat.flexGrow;
    delete rest.flexGrow;
  }
  if (flat.flexShrink !== undefined) {
    outer.flexShrink = flat.flexShrink;
    delete rest.flexShrink;
  }
  if (flat.flexBasis !== undefined) {
    outer.flexBasis = flat.flexBasis;
    delete rest.flexBasis;
  }
  if (flat.alignSelf !== undefined) {
    outer.alignSelf = flat.alignSelf;
    delete rest.alignSelf;
  }
  const hasOuterFlex = Object.keys(outer).length > 0;
  if (outer.flex !== undefined || outer.flexGrow !== undefined) {
    rest.alignSelf = "stretch";
  }
  return {
    outerFlexStyle: hasOuterFlex ? outer : undefined,
    innerStyle: rest as ViewStyle,
  };
}

export const TVFocusable = React.forwardRef<any, TVFocusableProps>(
  (
    {
      children,
      style,
      focusedStyle,
      isDefault = false,
      isSpatialFocused,
      disabled = false,
      onFocus,
      onBlur,
      onPress,
      nextFocusDown,
      nextFocusUp,
      nextFocusLeft,
      nextFocusRight,
      testID,
      accessibilityRole = "button",
      accessibilityState,
      ...props
    }: TVFocusableProps,
    ref
  ) => {
    const { colors } = useTheme();
    const focusBorderColor = colors.focus || colors.primary || "#F2B94B";
    const [isFocused, setIsFocused] = useState(false);
    const localRef = useRef<any>(null);

    useImperativeHandle(ref, () => ({
      focus: () => {
        if (Platform.OS === "web") {
          try {
            localRef.current?.focus?.();
          } catch {
            // Ignore web focus error
          }
        }
      },
    }));

    const handleFocus = () => {
      setIsFocused(true);
      if (onFocus) onFocus();
    };

    const handleBlur = () => {
      setIsFocused(false);
      if (onBlur) onBlur();
    };

    const isTV = isTVDevice() || isGoogleTV();
    const { outerFlexStyle, innerStyle } = React.useMemo(() => splitFlexStyle(style), [style]);

    // Sync DOM focus on web when spatial focus moves.
    // On native Android TV, D-pad events are owned by the JS Focus Scope engine
    // via MainActivity.kt dispatchKeyEvent, so we do NOT fight it with native focus calls.
    useEffect(() => {
      if (isSpatialFocused && Platform.OS === "web" && localRef.current) {
        try {
          localRef.current.focus?.();
        } catch {
          // Ignore focus errors
        }
      }
    }, [isSpatialFocused]);

    if (isTV) {
      const tvPressableProps: any = {
        ref: localRef,
        focusable: !disabled,
        accessible: true,
        accessibilityRole,
        hasTVPreferredFocus: isDefault,
        disabled,
        onFocus: handleFocus,
        onBlur: handleBlur,
        onPress: disabled ? undefined : onPress,
        testID,
        ...(Platform.OS === "android"
          ? {
              ...(nextFocusDown !== undefined ? { nextFocusDown: nextFocusDown ?? undefined } : {}),
              ...(nextFocusUp !== undefined ? { nextFocusUp: nextFocusUp ?? undefined } : {}),
              ...(nextFocusLeft !== undefined ? { nextFocusLeft: nextFocusLeft ?? undefined } : {}),
              ...(nextFocusRight !== undefined ? { nextFocusRight: nextFocusRight ?? undefined } : {}),
            }
          : {}),
        style: outerFlexStyle
          ? [styles.pressableWrapper, outerFlexStyle]
          : styles.pressableWrapper,
        ...props,
      };

      return (
        <Pressable
          {...tvPressableProps}
          accessibilityState={{
            ...accessibilityState,
            selected: Boolean(
              isSpatialFocused || isFocused || accessibilityState?.selected
            ),
            disabled: Boolean(disabled || accessibilityState?.disabled),
          }}
        >
          {({ focused }: { focused?: boolean }) => {
            const nativeFocused = typeof focused === "boolean" ? focused : isFocused;
            const activeFocus =
              typeof isSpatialFocused === "boolean"
                ? isSpatialFocused
                : Boolean(nativeFocused);
            return (
              <FocusAnimatedContainer
                isFocused={activeFocus}
                style={innerStyle}
                focusedStyle={focusedStyle}
                disabled={disabled}
                testID={testID}
              >
                {typeof children === "function"
                  ? children({ focused: activeFocus })
                  : children}
              </FocusAnimatedContainer>
            );
          }}
        </Pressable>
      );
    }

    return (
      <Pressable
        ref={localRef}
        style={(state: any) => {
          const nativeFocused = typeof state?.focused === "boolean" ? state.focused : isFocused;
          const activeFocus = Boolean(isSpatialFocused || nativeFocused);
          return [
            styles.container,
            style,
            activeFocus && styles.activeFocusedContainer,
            activeFocus && { borderColor: focusBorderColor },
            activeFocus && focusedStyle,
            disabled && { opacity: 0.5 },
          ];
        }}
        onPress={disabled ? undefined : onPress}
        onFocus={handleFocus}
        onBlur={handleBlur}
        disabled={disabled}
        testID={testID}
        {...props}
      >
        {(state: any) => {
          const nativeFocused = typeof state?.focused === "boolean" ? state.focused : isFocused;
          const activeFocus = Boolean(isSpatialFocused || nativeFocused);
          return typeof children === "function"
            ? children({ focused: activeFocus })
            : children;
        }}
      </Pressable>
    );
  }
);

TVFocusable.displayName = "TVFocusable";

const styles = StyleSheet.create({
  pressableWrapper: {
    overflow: "visible",
    ...(Platform.OS === "web" ? { outlineStyle: "none", outlineWidth: 0 } : {}),
  },
  container: {
    borderWidth: 2.5,
    borderColor: "transparent",
    borderRadius: 14,
    overflow: "visible",
    ...(Platform.OS === "web" ? { outlineStyle: "none", outlineWidth: 0 } : {}),
  },
  activeFocusedContainer: {
    borderWidth: 2.5,
    borderRadius: 14,
    zIndex: 20,
    ...(Platform.OS === "web"
      ? { outlineStyle: "none", outlineWidth: 0 }
      : {}),
  },
});
