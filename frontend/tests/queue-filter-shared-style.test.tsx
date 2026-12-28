import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("../src/ui")>();
  return { ...ui, inputStyle: `${ui.inputStyle} shared-input-style-marker` };
});

import { QueueFilters } from "../src/queue-filters";

afterEach(cleanup);

it("applies the shared input style to the labelled material filter without changing its behavior", () => {
  const onApply = vi.fn();
  render(<QueueFilters applied="" onApply={onApply} />);
  fireEvent.click(screen.getByRole("button", { name: "Open filter rail" }));

  const material = screen.getByRole("textbox", { name: "Filter by material" });
  expect(material).toHaveClass("shared-input-style-marker", "w-full");
  fireEvent.change(material, { target: { value: "PLA" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  expect(onApply).toHaveBeenCalledWith("material=PLA");
});
