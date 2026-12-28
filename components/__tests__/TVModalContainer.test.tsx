import React from "react";
import { Text } from "react-native";
import { render } from "@testing-library/react-native";
import { ModalPortalProvider, TVModalContainer } from "../TVModalContainer";

describe("TVModalContainer", () => {
  it("renders nothing when visible is false", () => {
    const { queryByText } = render(
      <ModalPortalProvider>
        <TVModalContainer visible={false}>
          <Text>Hidden Modal</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );
    expect(queryByText("Hidden Modal")).toBeNull();
  });

  it("renders modal content inside ModalPortalProvider root overlay without native Dialog", () => {
    const { getByText, rerender, queryByText } = render(
      <ModalPortalProvider>
        <Text>Base Screen</Text>
        <TVModalContainer visible={true}>
          <Text>In-Window Modal</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );

    expect(getByText("Base Screen", { includeHiddenElements: true })).toBeTruthy();
    expect(getByText("In-Window Modal")).toBeTruthy();

    rerender(
      <ModalPortalProvider>
        <Text>Base Screen</Text>
        <TVModalContainer visible={false}>
          <Text>In-Window Modal</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );

    expect(queryByText("In-Window Modal")).toBeNull();
  });

  it("falls back to rendering directly when mounted standalone without provider", () => {
    const { getByText } = render(
      <TVModalContainer visible={true}>
        <Text>Standalone Modal</Text>
      </TVModalContainer>
    );
    expect(getByText("Standalone Modal")).toBeTruthy();
  });

  it("updates portal entries in-place without changing z-order", () => {
    const { getAllByText, rerender } = render(
      <ModalPortalProvider>
        <TVModalContainer visible={true}>
          <Text>Modal-A v1</Text>
        </TVModalContainer>
        <TVModalContainer visible={true}>
          <Text>Modal-B</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );

    const initial = getAllByText(/Modal-/, { includeHiddenElements: true });
    expect(initial.map((n) => n.props.children)).toEqual(["Modal-A v1", "Modal-B"]);

    // Updating Modal-A must keep it behind Modal-B (no remove+append reorder)
    rerender(
      <ModalPortalProvider>
        <TVModalContainer visible={true}>
          <Text>Modal-A v2</Text>
        </TVModalContainer>
        <TVModalContainer visible={true}>
          <Text>Modal-B</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );

    const updated = getAllByText(/Modal-/, { includeHiddenElements: true });
    expect(updated.map((n) => n.props.children)).toEqual(["Modal-A v2", "Modal-B"]);
  });

  it("hides background and non-top stacked modals from Android TalkBack and iOS VoiceOver", () => {
    const { getByTestId, rerender } = render(
      <ModalPortalProvider>
        <Text>Base</Text>
        <TVModalContainer visible={false}>
          <Text>First</Text>
        </TVModalContainer>
        <TVModalContainer visible={false}>
          <Text>Second</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );

    // No modal open -> background visible to screen readers
    expect(getByTestId("modal-portal-background").props.importantForAccessibility).toBe("auto");
    expect(getByTestId("modal-portal-background").props.accessibilityElementsHidden).toBe(false);

    // Single modal open -> background hidden, top modal visible
    rerender(
      <ModalPortalProvider>
        <Text>Base</Text>
        <TVModalContainer visible={true}>
          <Text>First</Text>
        </TVModalContainer>
        <TVModalContainer visible={false}>
          <Text>Second</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );
    expect(
      getByTestId("modal-portal-background", { includeHiddenElements: true }).props.importantForAccessibility
    ).toBe("no-hide-descendants");
    expect(
      getByTestId("modal-portal-background", { includeHiddenElements: true }).props.accessibilityElementsHidden
    ).toBe(true);
    expect(getByTestId("modal-portal-entry-0").props.importantForAccessibility).toBe("auto");
    expect(getByTestId("modal-portal-entry-0").props.accessibilityElementsHidden).toBe(false);

    // Stacked modals -> background and First hidden, Second visible
    rerender(
      <ModalPortalProvider>
        <Text>Base</Text>
        <TVModalContainer visible={true}>
          <Text>First</Text>
        </TVModalContainer>
        <TVModalContainer visible={true}>
          <Text>Second</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );
    expect(
      getByTestId("modal-portal-entry-0", { includeHiddenElements: true }).props.importantForAccessibility
    ).toBe("no-hide-descendants");
    expect(
      getByTestId("modal-portal-entry-0", { includeHiddenElements: true }).props.accessibilityElementsHidden
    ).toBe(true);
    expect(getByTestId("modal-portal-entry-1").props.importantForAccessibility).toBe("auto");
    expect(getByTestId("modal-portal-entry-1").props.accessibilityElementsHidden).toBe(false);

    // Closing Second restores First as top; closing First restores background
    rerender(
      <ModalPortalProvider>
        <Text>Base</Text>
        <TVModalContainer visible={true}>
          <Text>First</Text>
        </TVModalContainer>
        <TVModalContainer visible={false}>
          <Text>Second</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );
    expect(getByTestId("modal-portal-entry-0").props.importantForAccessibility).toBe("auto");
    expect(
      getByTestId("modal-portal-background", { includeHiddenElements: true }).props.accessibilityElementsHidden
    ).toBe(true);

    rerender(
      <ModalPortalProvider>
        <Text>Base</Text>
        <TVModalContainer visible={false}>
          <Text>First</Text>
        </TVModalContainer>
        <TVModalContainer visible={false}>
          <Text>Second</Text>
        </TVModalContainer>
      </ModalPortalProvider>
    );
    expect(getByTestId("modal-portal-background").props.importantForAccessibility).toBe("auto");
    expect(getByTestId("modal-portal-background").props.accessibilityElementsHidden).toBe(false);
  });
});
