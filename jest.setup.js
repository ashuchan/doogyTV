/* global jest */
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

const rn = require("react-native");
if (!rn.TVEventHandler) {
  Object.defineProperty(rn, "TVEventHandler", {
    value: class MockTVEventHandler {
      enable = jest.fn();
      disable = jest.fn();
    },
    configurable: true,
    writable: true,
  });
}

// Run Animated timing/spring synchronously in Jest to prevent dangling timer act(...) warnings
if (rn.Animated) {
  jest.spyOn(rn.Animated, "timing").mockImplementation((value, config) => ({
    start: (cb) => {
      if (value && typeof value.setValue === "function" && typeof config?.toValue === "number") {
        value.setValue(config.toValue);
      }
      if (cb) cb({ finished: true });
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));

  jest.spyOn(rn.Animated, "spring").mockImplementation((value, config) => ({
    start: (cb) => {
      if (value && typeof value.setValue === "function" && typeof config?.toValue === "number") {
        value.setValue(config.toValue);
      }
      if (cb) cb({ finished: true });
    },
    stop: jest.fn(),
    reset: jest.fn(),
  }));

  jest.spyOn(rn.Animated, "loop").mockImplementation(() => ({
    start: jest.fn(),
    stop: jest.fn(),
    reset: jest.fn(),
  }));
}
