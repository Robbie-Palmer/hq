import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Button } from "@hq/ui/button";

it("keeps caller sizing and native disabled behaviour", () => {
  const click = vi.fn();
  render(
    <Button disabled className="h-12" onClick={click}>
      Submit
    </Button>,
  );
  const button = screen.getByRole("button", { name: "Submit" });
  expect(button).toHaveClass("h-12");
  expect(button).not.toHaveClass("h-9");
  fireEvent.click(button);
  expect(click).not.toHaveBeenCalled();
});

it("passes styles through to a link without wrapping it in a button", () => {
  render(
    <Button asChild variant="outline">
      <a href="/help">Help</a>
    </Button>,
  );
  expect(screen.getByRole("link")).toHaveClass("border");
  expect(screen.queryByRole("button")).toBeNull();
});
