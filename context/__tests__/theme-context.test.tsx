import React from "react";
import { Text, Pressable } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { render, fireEvent, waitFor } from "@testing-library/react-native";
import { ThemeProvider, useTheme } from "../theme-context";
import * as tvUtils from "@/utils/tv-utils";

function ThemeProbe() {
  const { theme, colors, toggleTheme } = useTheme();
  return (
    <>
      <Text testID="theme-value">{theme}</Text>
      <Text testID="theme-bg">{colors.background}</Text>
      <Pressable testID="theme-toggle" onPress={toggleTheme}>
        <Text>Toggle</Text>
      </Pressable>
    </>
  );
}

describe("ThemeProvider", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    (AsyncStorage.setItem as jest.Mock).mockResolvedValue(undefined);
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(false);
    jest.spyOn(tvUtils, "isGoogleTV").mockReturnValue(false);
  });

  it("isolates TV theme under 'tv-theme' and ignores cached mobile 'theme' = 'light'", async () => {
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    (AsyncStorage.getItem as jest.Mock).mockImplementation(async (key: string) =>
      key === "theme" ? "light" : null
    );

    const { getByTestId } = render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(AsyncStorage.getItem).toHaveBeenCalledWith("tv-theme");
      expect(getByTestId("theme-value").props.children).toBe("dark");
      expect(getByTestId("theme-bg").props.children).toBe("#12131C");
    });

    fireEvent.press(getByTestId("theme-toggle"));
    await waitFor(() => {
      expect(AsyncStorage.setItem).toHaveBeenCalledWith("tv-theme", "light");
      expect(getByTestId("theme-value").props.children).toBe("light");
    });
  });

  it("reads and persists mobile theme under 'theme' and falls back on invalid stored values", async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce("corrupted-value");

    const { getByTestId } = render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(AsyncStorage.getItem).toHaveBeenCalledWith("theme");
      expect(getByTestId("theme-value").props.children).toBe("light");
    });

    fireEvent.press(getByTestId("theme-toggle"));
    await waitFor(() => {
      expect(AsyncStorage.setItem).toHaveBeenCalledWith("theme", "dark");
      expect(getByTestId("theme-value").props.children).toBe("dark");
    });
  });

  it("handles AsyncStorage read errors gracefully and keeps TV dark", async () => {
    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(tvUtils, "isTVDevice").mockReturnValue(true);
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error("storage unavailable"));

    const { getByTestId } = render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(getByTestId("theme-value").props.children).toBe("dark");
      expect(errSpy).toHaveBeenCalled();
    });
    errSpy.mockRestore();
  });
});
