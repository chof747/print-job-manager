import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("../src/ui")>();
  return { ...ui, inputStyle: `${ui.inputStyle} shared-input-style-marker` };
});

import { OperatorSetup } from "../src/operator-setup";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("uses the shared style for registered material fields while preserving their save interaction", async () => {
  const fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  render(<OperatorSetup apiBaseUrl="http://localhost:8000/api/v1" />);
  fireEvent.click(screen.getByRole("button", { name: "Add material" }));
  const form = screen.getByRole("region", { name: "Material setup" });
  const material = within(form).getByRole("textbox", { name: "Material type" });
  expect(material).toHaveClass("shared-input-style-marker", "w-full");
  fireEvent.change(material, { target: { value: "PLA" } });
  fireEvent.change(within(form).getByLabelText("Color"), { target: { value: "black" } });
  fireEvent.change(within(form).getByLabelText("Amount (grams)"), { target: { value: "125.5" } });
  fireEvent.click(within(form).getByRole("button", { name: "Save material" }));
  expect(await within(form).findByRole("status")).toHaveTextContent("Material saved");
  const [, request] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(String(request.body))).toEqual({ materialType: "PLA", color: "black", amountGrams: 125.5 });
});
