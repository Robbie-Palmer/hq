import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/tests/test-utils";

const mocks = vi.hoisted(() => ({
  useSession: vi.fn(),
  fetchAllSavedRecipes: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: mocks.useSession },
}));

vi.mock("@/components/recipes/logged-out-landing", () => ({
  LoggedOutLanding: ({ recipes }: { recipes?: unknown[] }) => (
    <div>{recipes ? "Public landing" : "Public landing loading"}</div>
  ),
}));

vi.mock("@/components/recipes/recipe-box-view", () => ({
  RecipeBoxView: () => <div>Your recipe box</div>,
}));

vi.mock("@/lib/api/saved-recipes", () => ({
  fetchAllSavedRecipes: mocks.fetchAllSavedRecipes,
}));

vi.mock("@/lib/api/recipes", () => ({
  recipeRecordsToCards: () => [],
}));

import { RecipeHome } from "@/components/recipes/recipe-home";

describe("RecipeHome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchAllSavedRecipes.mockResolvedValue([]);
    document.title = "";
  });

  it("shows the public landing page to logged-out visitors", async () => {
    mocks.useSession.mockReturnValue({ data: null, isPending: false });

    render(<RecipeHome />);

    expect(await screen.findByText("Public landing")).toBeInTheDocument();
    expect(screen.queryByText("Your recipe box")).not.toBeInTheDocument();
  });

  it("keeps the public introduction mounted while recipes load", async () => {
    mocks.useSession.mockReturnValue({ data: null, isPending: false });
    render(<RecipeHome />);
    const introduction = screen.getByText("Public landing loading");
    expect(await screen.findByText("Public landing")).toBe(introduction);
  });

  it("keeps the personal recipe box and title for signed-in users", () => {
    mocks.useSession.mockReturnValue({
      data: { user: { id: "user-1" } },
      isPending: false,
    });

    render(<RecipeHome />);

    expect(screen.getByText("Your recipe box")).toBeInTheDocument();
    expect(screen.queryByText("Public landing")).not.toBeInTheDocument();
    expect(document.title).toBe("Your recipe box | Robbie's Recipes");
  });

  it("renders a neutral shell while the session is loading", () => {
    mocks.useSession.mockReturnValue({ data: null, isPending: true });

    render(<RecipeHome />);

    expect(
      screen.getByRole("status", { name: "Loading recipes" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Public landing")).not.toBeInTheDocument();
    expect(screen.queryByText("Your recipe box")).not.toBeInTheDocument();
    expect(document.title).toBe("");
  });

  it("distinguishes a public recipe load error from an empty catalog", async () => {
    mocks.useSession.mockReturnValue({ data: null, isPending: false });
    mocks.fetchAllSavedRecipes.mockRejectedValueOnce(new Error("offline"));

    render(<RecipeHome />);

    expect(
      await screen.findByText("Public recipes could not be loaded."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Public landing")).not.toBeInTheDocument();
  });
});
