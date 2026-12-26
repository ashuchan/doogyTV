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

    expect(getByText("Base Screen")).toBeTruthy();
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

    const initial = getAllByText(/Modal-/);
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

    const updated = getAllByText(/Modal-/);
    expect(updated.map((n) => n.props.children)).toEqual(["Modal-A v2", "Modal-B"]);
  });
});
