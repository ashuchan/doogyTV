import React from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import { render, act, fireEvent } from "@testing-library/react-native";
import { JioTVLanguagePickerModal } from "../JioTVLanguagePickerModal";
import { useTVNavigationStore } from "@/store/tv-navigation-store";

describe("JioTVLanguagePickerModal", () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, "OS", "android");
    useTVNavigationStore.setState({ focusScopeStack: [] });
  });

  it("navigates 3-column language grid and selects/closes cleanly", () => {
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const { getByTestId } = render(
      <JioTVLanguagePickerModal
        visible={true}
        languages={["English", "Hindi", "Tamil", "Telugu"]}
        selectedLanguage={null}
        onSelect={onSelect}
        onClose={onClose}
      />
    );

    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "right", keyCode: 22 });
    });
    act(() => {
      DeviceEventEmitter.emit("onTVKeyEvent", { eventType: "select", keyCode: 23 });
    });
    expect(onSelect).toHaveBeenCalledWith("Hindi");
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.press(getByTestId("lang-option-all"));
    expect(onSelect).toHaveBeenCalledWith(null);
  });
});
