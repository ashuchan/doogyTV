import React from "react";
import { Text, Platform } from "react-native";
import { render } from "@testing-library/react-native";
import { ErrorBoundary } from "../error-boundary";

function Boom({ message = "Kaboom!" }: { message?: string }): React.ReactElement {
  throw new Error(message);
}

describe("ErrorBoundary", () => {
  const originalDev = (global as any).__DEV__;

  beforeEach(() => {
    (global as any).__DEV__ = true;
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    (global as any).__DEV__ = originalDev;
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

  it("shows raw error message in __DEV__ on native and invokes onError callback", () => {
    jest.replaceProperty(Platform, "OS", "android");
    const onError = jest.fn();
    const { getByText } = render(
      <ErrorBoundary onError={onError}>
        <Boom message="Native crash" />
      </ErrorBoundary>
    );

    expect(getByText("Something went wrong")).toBeTruthy();
    expect(getByText("Native crash")).toBeTruthy();
    expect(getByText("Please restart the app or try again.")).toBeTruthy();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("redacts raw error message in production builds on native", () => {
    (global as any).__DEV__ = false;
    jest.replaceProperty(Platform, "OS", "android");
    const { getByText, queryByText } = render(
      <ErrorBoundary>
        <Boom message="SECRET_TOKEN=abc123" />
      </ErrorBoundary>
    );

    expect(getByText("Something went wrong")).toBeTruthy();
    expect(getByText("An unexpected error occurred. Please try again.")).toBeTruthy();
    expect(queryByText("SECRET_TOKEN=abc123")).toBeNull();
  });

  it("sends error to allowed parent origin on web using parsed origin (no wildcard)", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const origWindow = (global as any).window;
    const postMessage = jest.fn();
    (global as any).window = {
      parent: { postMessage },
      addEventListener: jest.fn(),
    };
    (global as any).document = { referrer: "http://localhost:3000/preview/123" };

    const { toJSON } = render(
      <ErrorBoundary>
        <Boom message="Web crash" />
      </ErrorBoundary>
    );

    const rendered = JSON.stringify(toJSON());
    expect(rendered).toContain("Something went wrong");
    expect(rendered).toContain("Web crash");
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ERROR",
        error: expect.objectContaining({ message: "Web crash" }),
      }),
      "http://localhost:3000"
    );
    expect(console.debug).not.toHaveBeenCalled();

    (global as any).window = origWindow;
    delete (global as any).document;
  });

  it("redacts stack/message in production on web and drops untrusted parent origins", () => {
    (global as any).__DEV__ = false;
    jest.replaceProperty(Platform, "OS", "web");
    const origWindow = (global as any).window;
    const postMessage = jest.fn();
    (global as any).window = {
      parent: { postMessage },
      addEventListener: jest.fn(),
    };
    (global as any).document = { referrer: "https://evil.example/frame" };

    const { toJSON } = render(
      <ErrorBoundary>
        <Boom message="SECRET_WEB_STACK" />
      </ErrorBoundary>
    );

    const rendered = JSON.stringify(toJSON());
    expect(rendered).toContain("An unexpected error occurred. Please try again.");
    expect(rendered).not.toContain("SECRET_WEB_STACK");
    expect(rendered).not.toContain("<pre");
    expect(postMessage).not.toHaveBeenCalled();

    (global as any).window = origWindow;
    delete (global as any).document;
  });

  it("redacts postMessage payload in production even for allowed parent origins", () => {
    (global as any).__DEV__ = false;
    jest.replaceProperty(Platform, "OS", "web");
    const origWindow = (global as any).window;
    const postMessage = jest.fn();
    (global as any).window = {
      parent: { postMessage },
      addEventListener: jest.fn(),
    };
    (global as any).document = { referrer: "https://rork.app/embed" };

    render(
      <ErrorBoundary>
        <Boom message="LEAKED_JWT_XYZ" />
      </ErrorBoundary>
    );

    expect(postMessage).toHaveBeenCalledTimes(1);
    const [payload, targetOrigin] = postMessage.mock.calls[0];
    expect(targetOrigin).toBe("https://rork.app");
    expect(payload.error.message).toBe("An unexpected error occurred.");
    expect(payload.error.stack).toBeUndefined();
    expect(payload.error.componentStack).toBeUndefined();

    (global as any).window = origWindow;
    delete (global as any).document;
  });

  it("ignores malformed referrer and postMessage exceptions without monkey-patching console.error", () => {
    jest.replaceProperty(Platform, "OS", "web");
    const origWindow = (global as any).window;
    const postMessage = jest.fn(() => {
      throw new Error("postMessage blocked");
    });
    (global as any).window = {
      parent: { postMessage },
      addEventListener: jest.fn(),
    };
    (global as any).document = { referrer: "not-a-valid-url" };

    expect(() =>
      render(
        <ErrorBoundary>
          <Boom message="Bad ref" />
        </ErrorBoundary>
      )
    ).not.toThrow();
    expect(postMessage).not.toHaveBeenCalled();

    (global as any).document = { referrer: "https://rorkai.com/app" };
    expect(() =>
      render(
        <ErrorBoundary>
          <Boom message="Blocked pm" />
        </ErrorBoundary>
      )
    ).not.toThrow();

    (global as any).window = origWindow;
    delete (global as any).document;
  });

  it("registers global error and unhandledrejection listeners without monkey-patching console.error", () => {
    jest.isolateModules(() => {
      const rn = require("react-native");
      jest.replaceProperty(rn.Platform, "OS", "web");
      const listeners: Record<string, any> = {};
      const postMessage = jest.fn();
      const origWin = (global as any).window;
      const origConsoleError = console.error;
      (global as any).window = {
        addEventListener: jest.fn((evt: string, cb: any) => {
          listeners[evt] = cb;
        }),
        parent: { postMessage },
      };
      (global as any).document = { referrer: "https://rork.app/test" };

      require("../error-boundary");
      expect(console.error).toBe(origConsoleError);

      listeners.error?.({ error: new Error("win err") });
      listeners.error?.({ message: "fallback err" });
      listeners.unhandledrejection?.({ reason: "rej" });
      expect(postMessage).toHaveBeenCalledTimes(3);
      expect(postMessage).toHaveBeenCalledWith(expect.anything(), "https://rork.app");

      // Untrusted origin receives zero calls
      postMessage.mockClear();
      (global as any).document = { referrer: "https://other.example" };
      listeners.error?.({ error: new Error("blocked") });
      expect(postMessage).not.toHaveBeenCalled();

      (global as any).window = origWin;
      delete (global as any).document;
    });
  });
});
