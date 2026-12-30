import React from "react";
import { View, Text } from "react-native";
import { render, fireEvent, act } from "@testing-library/react-native";
import { TVFocusable } from "../TVFocusable";
import { isTVDevice } from "@/utils/tv-utils";

jest.mock("react-native", () => {
  const reactNative = jest.requireActual("react-native");
  const React = require("react");
  const MockPressable = React.forwardRef(({ children, onFocus, onBlur, style, ...props }: any, ref: any) => {
    const [focused, setFocused] = React.useState(false);
    const handleFocus = (e: any) => {
      setFocused(true);
      if (onFocus) onFocus(e);
    };
    const handleBlur = (e: any) => {
      setFocused(false);
      if (onBlur) onBlur(e);
    };
    return (
      <reactNative.View
        ref={ref}
        {...props}
        onFocus={handleFocus}
        onBlur={handleBlur}
        style={typeof style === "function" ? style({ focused }) : style}
      >
        {typeof children === "function" ? children({ focused }) : children}
      </reactNative.View>
    );
  });
  MockPressable.displayName = "Pressable";
  
  return new Proxy(reactNative, {
    get(target, prop) {
      if (prop === "Pressable") {
        return MockPressable;
      }
      if (prop === "findNodeHandle") {
        return () => 1;
      }
      return target[prop];
    }
  });
});

jest.mock("@/utils/tv-utils", () => ({
  isTVDevice: jest.fn().mockReturnValue(false),
  isGoogleTV: jest.fn().mockReturnValue(false),
}));

jest.mock("react-native/Libraries/Animated/Animated", () => {
  const ActualAnimated = jest.requireActual("react-native/Libraries/Animated/Animated");
  const mocked = {
    ...ActualAnimated,
    timing: (value: any, config: any) => ({
      start: (callback?: any) => {
        value.setValue(config.toValue);
        if (callback) callback({ finished: true });
      },
    }),
  };
  return {
    __esModule: true,
    default: mocked,
    ...mocked
  };
});

describe("TVFocusable component", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should render children correctly", () => {
    const { getByText } = render(
      <TVFocusable>
        <Text>Test Focusable</Text>
      </TVFocusable>
    );

    expect(getByText("Test Focusable")).toBeTruthy();
  });

  it("should fire onPress handler when pressed", () => {
    const onPressMock = jest.fn();
    const { getByText } = render(
      <TVFocusable onPress={onPressMock}>
        <Text>Press Me</Text>
      </TVFocusable>
    );

    fireEvent.press(getByText("Press Me"));
    expect(onPressMock).toHaveBeenCalledTimes(1);
  });

  it("should call onFocus when focused", () => {
    const onFocusMock = jest.fn();
    const { getByTestId } = render(
      <TVFocusable onFocus={onFocusMock} testID="focusable-node">
        <Text>Focusable Node</Text>
      </TVFocusable>
    );

    const pressable = getByTestId("focusable-node");
    act(() => {
      fireEvent(pressable, "onFocus");
    });
    expect(onFocusMock).toHaveBeenCalledTimes(1);
  });

  it("should call onBlur when blurred", () => {
    const onBlurMock = jest.fn();
    const { getByTestId } = render(
      <TVFocusable onBlur={onBlurMock} testID="focusable-node">
        <Text>Blur Node</Text>
      </TVFocusable>
    );

    const pressable = getByTestId("focusable-node");
    act(() => {
      fireEvent(pressable, "onBlur");
    });
    expect(onBlurMock).toHaveBeenCalledTimes(1);
  });

  it("should apply focus styling on TV when focused", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);
    const { getByTestId } = render(
      <TVFocusable testID="focusable-node">
        <Text>Glow Node</Text>
      </TVFocusable>
    );

    const pressable = getByTestId("focusable-node");
    act(() => {
      fireEvent(pressable, "onFocus");
    });
    
    // Re-query the container to get the fresh reference after state/style re-render
    const container = getByTestId("focusable-node-container");
    
    // Flat style check
    const appliedStyles = [container.props.style].flat(Infinity);
    const hasFocusStyle = appliedStyles.some((s: any) => s && s.borderColor === "#F2B94B");
    expect(hasFocusStyle).toBe(true);
  });

  it("should request TV focus if isDefault and isTV are true", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);
    const { getByTestId } = render(
      <TVFocusable testID="focusable-node" isDefault={true}>
        <Text>Default Node</Text>
      </TVFocusable>
    );

    expect(getByTestId("focusable-node").props.hasTVPreferredFocus).toBe(true);
  });

  it("should dynamically move focus highlight between multiple items without sticking", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);
    
    const { getByTestId } = render(
      <View>
        <TVFocusable testID="item-1">
          <Text>Item 1</Text>
        </TVFocusable>
        <TVFocusable testID="item-2">
          <Text>Item 2</Text>
        </TVFocusable>
      </View>
    );

    const pressable1 = getByTestId("item-1");
    const pressable2 = getByTestId("item-2");

    // 1. Focus Item 1
    act(() => {
      fireEvent(pressable1, "onFocus");
    });

    let container1 = getByTestId("item-1-container");
    let container2 = getByTestId("item-2-container");

    let styles1 = [container1.props.style].flat(Infinity);
    let styles2 = [container2.props.style].flat(Infinity);

    expect(styles1.some((s: any) => s && s.borderColor === "#F2B94B")).toBe(true);
    expect(styles2.some((s: any) => s && s.borderColor === "#F2B94B")).toBe(false);

    // 2. Move focus to Item 2 (blur item 1, focus item 2)
    act(() => {
      fireEvent(pressable1, "onBlur");
      fireEvent(pressable2, "onFocus");
    });

    container1 = getByTestId("item-1-container");
    container2 = getByTestId("item-2-container");

    styles1 = [container1.props.style].flat(Infinity);
    styles2 = [container2.props.style].flat(Infinity);

    // Item 1 MUST lose its highlight, Item 2 MUST gain it
    expect(styles1.some((s: any) => s && s.borderColor === "#F2B94B")).toBe(false);
    expect(styles2.some((s: any) => s && s.borderColor === "#F2B94B")).toBe(true);
  });

  it("should preserve caller width and flexDirection without adding shadow/elevation", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);

    const { getByTestId } = render(
      <TVFocusable
        testID="layout-node"
        isSpatialFocused={true}
        style={{ width: 220, flexDirection: "row", alignItems: "center" }}
      >
        <Text>Row Child</Text>
      </TVFocusable>
    );

    const container = getByTestId("layout-node-container");
    const mergedStyle = Object.assign({}, ...[container.props.style].flat(Infinity).filter(Boolean));
    expect(mergedStyle.width).toBe(220);
    expect(mergedStyle.flexDirection).toBe("row");
    expect(mergedStyle.borderColor).toBe("#F2B94B");
    expect(mergedStyle.borderWidth).toBe(2.5);
    expect(mergedStyle.elevation).toBeUndefined();
    expect(mergedStyle.shadowRadius).toBeUndefined();
  });

  it("should forward flex layout props onto the outer Pressable and strip them from inner Animated.View", () => {
    (isTVDevice as jest.Mock).mockReturnValue(true);

    const { getByTestId } = render(
      <TVFocusable
        testID="flex-node"
        style={{ flex: 1, flexGrow: 1, flexShrink: 0, flexBasis: 0, alignSelf: "flex-start" }}
      >
        <Text>Flex Child</Text>
      </TVFocusable>
    );

    const pressable = getByTestId("flex-node");
    const outerStyle = Object.assign({}, ...[pressable.props.style].flat(Infinity).filter(Boolean));
    expect(outerStyle.flex).toBe(1);
    expect(outerStyle.flexGrow).toBe(1);
    expect(outerStyle.flexShrink).toBe(0);
    expect(outerStyle.flexBasis).toBe(0);
    expect(outerStyle.alignSelf).toBe("flex-start");

    const innerContainer = getByTestId("flex-node-container");
    const innerStyle = Object.assign({}, ...[innerContainer.props.style].flat(Infinity).filter(Boolean));
    expect(innerStyle.flex).toBeUndefined();
    expect(innerStyle.flexGrow).toBeUndefined();
    expect(innerStyle.flexShrink).toBeUndefined();
    expect(innerStyle.flexBasis).toBeUndefined();
    expect(innerStyle.alignSelf).toBe("stretch");
  });

  it("should support ref.focus() and spatial focus sync on web", () => {
    const { Platform } = require("react-native");
    jest.replaceProperty(Platform, "OS", "web");
    (isTVDevice as jest.Mock).mockReturnValue(false);
    const ref = React.createRef<any>();

    const { getByText } = render(
      <TVFocusable ref={ref} isSpatialFocused={true}>
        {({ focused }) => <Text>{focused ? "Web Focused" : "Not Focused"}</Text>}
      </TVFocusable>
    );

    expect(getByText("Web Focused")).toBeTruthy();
    expect(() => ref.current?.focus()).not.toThrow();
    jest.replaceProperty(Platform, "OS", "android");
  });

  it("skips Animated.spring on initial unfocused mount and springs only on focus transitions", () => {
    const { Animated } = require("react-native");
    (isTVDevice as jest.Mock).mockReturnValue(true);
    const springSpy = jest.spyOn(Animated, "spring");
    springSpy.mockClear();

    const { rerender } = render(
      <TVFocusable testID="no-mount-spring" isSpatialFocused={false}>
        <Text>Idle Item</Text>
      </TVFocusable>
    );
    expect(springSpy).not.toHaveBeenCalled();

    rerender(
      <TVFocusable testID="no-mount-spring" isSpatialFocused={true}>
        <Text>Focused Item</Text>
      </TVFocusable>
    );
    expect(springSpy).toHaveBeenCalledTimes(1);
    springSpy.mockRestore();
  });
});
