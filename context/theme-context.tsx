import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from "react";
import { useColorScheme } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { lightColors, darkColors } from "@/constants/colors";

import { isTVDevice, isGoogleTV } from "@/utils/tv-utils";

type Theme = "light" | "dark";

type ThemeContextType = {
  theme: Theme;
  colors: typeof lightColors;
  toggleTheme: () => void;
};

const ThemeContext = createContext<ThemeContextType>({
  theme: "dark",
  colors: darkColors,
  toggleTheme: () => {},
});

export const useTheme = () => useContext(ThemeContext);

type ThemeProviderProps = {
  children: React.ReactNode;
};

export const ThemeProvider = ({ children }: ThemeProviderProps) => {
  const systemColorScheme = useColorScheme() as Theme;
  const isTV = isTVDevice() || isGoogleTV();
  const [theme, setTheme] = useState<Theme>(isTV ? "dark" : "light");
  const [isLoaded, setIsLoaded] = useState(false);

  const themeStorageKey = isTV ? "tv-theme" : "theme";

  useEffect(() => {
    const loadTheme = async () => {
      try {
        const savedTheme = await AsyncStorage.getItem(themeStorageKey);
        if (savedTheme === "light" || savedTheme === "dark") {
          setTheme(savedTheme);
        } else {
          setTheme(isTV ? "dark" : (systemColorScheme || "light"));
        }
      } catch (error) {
        console.error("Failed to load theme:", error);
      } finally {
        setIsLoaded(true);
      }
    };

    loadTheme();
  }, [systemColorScheme, isTV, themeStorageKey]);

  const toggleTheme = useCallback(async () => {
    const newTheme = theme === "light" ? "dark" : "light";
    setTheme(newTheme);
    try {
      await AsyncStorage.setItem(themeStorageKey, newTheme);
    } catch (error) {
      console.error("Failed to save theme:", error);
    }
  }, [theme, themeStorageKey]);

  const colors = theme === "light" ? lightColors : darkColors;

  const value = useMemo(
    () => ({ theme, colors, toggleTheme }),
    [theme, colors, toggleTheme]
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};