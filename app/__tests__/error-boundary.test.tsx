import React from "react";
import { Text, Platform } from "react-native";
import { render } from "@testing-library/react-native";
import { ErrorBoundary } from "../error-boundary";

function Boom({ message = "Kaboom!" }: { message?: string }): React.ReactElement {
  throw new Error(message);
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("renders children when there is no error", () => {
    const { getByText } = render(
      <ErrorBoundary>
        <Text>Safe Content</Text>
      </ErrorBoundary>
    );
    expect(getByText("Safe Content")).toBeTruthy();
  });

  it("catches error on native and invokes onError callback", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const onError = jest.fn();
    const { getByText } = render(
      <ErrorBoundary onError={onError}>
        <Boom message="Native crash" />
      </ErrorBoundary>
    );

    expect(getByText("Something went wrong")).toBeTruthy();
    expect(getByText("Native crash")).toBeTruthy();
    expect(getByText("Please check your device logs for more details.")).toBeTruthy();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("renders web fallback when Platform.OS is web", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const origWindow = (global as any).window;
    const postMessage = jest.fn();
    (global as any).window = {
      parent: { postMessage },
      addEventListener: jest.fn(),
    };
    (global as any).document = { referrer: "http://localhost:3000" };

    const { toJSON } = render(
      <ErrorBoundary>
        <Boom message="Web crash" />
      </ErrorBoundary>
    );

    const rendered = JSON.stringify(toJSON());
    expect(rendered).toContain("Something went wrong");
    expect(rendered).toContain("Web crash");
    expect(postMessage).toHaveBeenCalled();

    (global as any).window = origWindow;
    delete (global as any).document;
  });

  it("registers global error and unhandledrejection listeners when imported on web", () => {
    jest.isolateModules(() => {
      const rn = require("react-native");
      jest.replaceProperty(rn.Platform, "OS", "web");
      const listeners: Record<string, any> = {};
      const postMessage = jest.fn();
      const origWin = (global as any).window;
      const origConsoleError = console.error;
      (global as any).window = {
        addEventListener: jest.fn((evt: string, cb: any) => { listeners[evt] = cb; }),
        parent: { postMessage },
      };
      (global as any).document = { referrer: "https://other.example" };
      require("../error-boundary");
      listeners.error?.({ error: new Error("win err") });
      listeners.unhandledrejection?.({ reason: "rej" });
      console.error = origConsoleError;
      expect(postMessage).toHaveBeenCalled();
      (global as any).window = origWin;
      delete (global as any).document;
    });
  });
});
