import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import * as ui from "../src/ui";

afterEach(cleanup);

it("offers a reusable baseline that composes with layout classes on native text inputs", () => {
  const baselineClasses = [
    "rounded-xl", "border", "border-slate-300", "bg-white", "px-3", "py-2",
    "text-slate-900", "shadow-sm", "focus-visible:outline-none", "focus-visible:ring-2",
    "focus-visible:ring-cyan-400",
  ];
  const sharedStyle = (Object.values(ui) as unknown[]).find(
    (value): value is string => typeof value === "string" && baselineClasses.every((name) => value.split(/\s+/).includes(name)),
  );

  expect(sharedStyle).toBeDefined();
  render(<ui.FormField label="Name"><input className={`${sharedStyle} w-full`} /></ui.FormField>);
  const input = screen.getByRole("textbox", { name: "Name" });
  expect(input).toHaveClass(...baselineClasses, "w-full");
  input.focus();
  expect(input).toHaveFocus();
});
