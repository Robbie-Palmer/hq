import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ThemeProvider } from "../src/theme-provider";

vi.mock("next-themes", () => ({
  ThemeProvider: (props: object) => <output>{JSON.stringify(props)}</output>,
}));

it("defaults to a dark class theme while allowing app overrides", () => {
  const view = render(<ThemeProvider />);
  expect(JSON.parse(screen.getByRole("status").textContent ?? "")).toEqual({
    attribute: "class",
    defaultTheme: "dark",
    enableSystem: false,
    disableTransitionOnChange: true,
  });
  view.rerender(<ThemeProvider forcedTheme="light" enableSystem />);
  expect(JSON.parse(screen.getByRole("status").textContent ?? "")).toMatchObject({
    forcedTheme: "light",
    enableSystem: true,
  });
});
