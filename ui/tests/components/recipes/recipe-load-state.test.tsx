import { describe, expect, it } from "vitest";
import {
  RecipeLoadError,
  RecipeQueryStatus,
} from "@/components/recipes/recipe-load-state";
import {
  RecipeNotices,
  RecipeSyncButton,
} from "@/components/recipes/recipe-notices";
import { render, screen } from "@/tests/test-utils";

describe("RecipeLoadError", () => {
  it("uses a document navigation so the service worker can restore recipes", () => {
    render(<RecipeLoadError title="You're offline" message="Unavailable" />);

    expect(
      screen.getByRole("link", { name: /back to recipes/i }),
    ).toHaveAttribute("href", "/recipes");
  });
});

describe("RecipeQueryStatus", () => {
  it("reports an initial load error without presenting it as empty data", () => {
    render(
      <RecipeQueryStatus
        error={new Error("offline")}
        hasData={false}
        subject="public recipes"
      />,
    );

    expect(
      screen.getByText("Public recipes could not be loaded."),
    ).toBeInTheDocument();
  });

  it("keeps cached data visible when a background refresh fails", () => {
    render(
      <RecipeQueryStatus
        error={new Error("offline")}
        hasData
        subject="your recipe box"
      />,
    );

    expect(
      screen.getByText("Couldn’t refresh your recipe box. Showing saved data."),
    ).toBeInTheDocument();
  });

  it("keeps refresh errors outside the page content and collapsed", () => {
    render(
      <RecipeNotices>
        <RecipeSyncButton />
        <main>
          <RecipeQueryStatus
            error={new Error("offline")}
            hasData
            subject="your kitchen"
          />
        </main>
      </RecipeNotices>,
    );
    expect(screen.getByRole("main")).toBeEmptyDOMElement();
    const notice = screen.getByText(/Couldn’t refresh your kitchen/);
    expect(notice.closest("details")).toHaveClass("size-9");
    expect(notice).not.toBeVisible();
    screen.getByLabelText("Sync status").click();
    expect(notice).toBeVisible();
  });

  it("stays quiet whenever cached data is available without an error", () => {
    const view = render(
      <RecipeQueryStatus error={null} hasData subject="this recipe" />,
    );

    expect(view.container).toBeEmptyDOMElement();
  });
});
