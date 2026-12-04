// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PlacementsField } from "./PlacementsField";

afterEach(() => cleanup());

function hiddenPlacements(container: HTMLElement): unknown {
  const input = container.querySelector('input[name="placements"]');
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("expected the hidden placements input");
  }
  return JSON.parse(input.value);
}

describe("PlacementsField", () => {
  it("starts with one row and submits what is typed as one JSON field", () => {
    const { container } = render(<PlacementsField />);
    expect(hiddenPlacements(container)).toEqual([{ name: "" }]);

    fireEvent.change(screen.getByLabelText("Placement 1 name"), {
      target: { value: "Meta feed" },
    });
    fireEvent.change(screen.getByLabelText("Placement 1 width"), {
      target: { value: "1080" },
    });
    fireEvent.change(screen.getByLabelText("Placement 1 height"), {
      target: { value: "1350" },
    });
    fireEvent.change(screen.getByLabelText("Placement 1 aspect ratio"), {
      target: { value: "4:5" },
    });
    expect(hiddenPlacements(container)).toEqual([
      {
        name: "Meta feed",
        pixelWidth: 1080,
        pixelHeight: 1350,
        aspectRatio: "4:5",
      },
    ]);
  });

  it("adds and removes rows while never dropping below one", () => {
    const { container } = render(<PlacementsField />);
    const removeFirst = screen.getByRole("button", {
      name: "Remove placement 1",
    });
    expect(removeFirst.hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Add placement" }));
    fireEvent.change(screen.getByLabelText("Placement 1 name"), {
      target: { value: "Meta feed" },
    });
    fireEvent.change(screen.getByLabelText("Placement 2 name"), {
      target: { value: "Story" },
    });
    fireEvent.change(screen.getByLabelText("Placement 2 aspect ratio"), {
      target: { value: "9:16" },
    });
    expect(hiddenPlacements(container)).toEqual([
      { name: "Meta feed" },
      { name: "Story", aspectRatio: "9:16" },
    ]);
    expect(removeFirst.hasAttribute("disabled")).toBe(false);

    fireEvent.click(removeFirst);
    // The surviving row keeps its own values under the renumbered label.
    expect(hiddenPlacements(container)).toEqual([
      { name: "Story", aspectRatio: "9:16" },
    ]);
    expect(
      screen
        .getByRole("button", { name: "Remove placement 1" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});
