import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { Toaster } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RecipeNotices,
  RecipeSyncButton,
} from "@/components/recipes/recipe-notices";
import { RecipeShoppingListButton } from "@/components/recipes/recipe-shopping-list-button";
import {
  ShoppingListBoundary,
  ShoppingSyncProvider,
  useStartNewShoppingList,
} from "@/components/recipes/shopping/shopping-list-boundary";
import { ApiError } from "@/lib/api/http";
import type { StoredShoppingList } from "@/lib/api/shopping-lists";
import {
  addExtra,
  addRecipe,
  getShoppingListSnapshot,
  savePlannedMeal,
  toggleChecked,
} from "@/lib/shopping/shoppingListStore";
import { __resetShoppingListForTests } from "@/tests/support/recipe-state";

const mocks = vi.hoisted(() => ({
  useSession: vi.fn(),
  applyShoppingListCommand: vi.fn(),
  captureRecipeProductActivity: vi.fn(),
  getCurrentShoppingList: vi.fn(),
  enqueueShoppingCommand: vi.fn(),
  listShoppingCommands: vi.fn(),
  loadOfflineShoppingListSnapshot: vi.fn(),
  saveCurrentShoppingList: vi.fn(),
  saveOfflineShoppingListSnapshot: vi.fn(),
  removeShoppingCommand: vi.fn(),
  startNewShoppingList: vi.fn(),
  toastError: vi.fn(),
  updateShoppingCommand: vi.fn(),
}));

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: { ...actual.toast, error: mocks.toastError } };
});

vi.mock("@/lib/analytics/recipe-product", () => ({
  captureRecipeProductActivity: mocks.captureRecipeProductActivity,
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: mocks.useSession,
  },
}));

vi.mock("@/lib/api/shopping-lists", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/shopping-lists")>()),
  applyShoppingListCommand: mocks.applyShoppingListCommand,
  getCurrentShoppingList: mocks.getCurrentShoppingList,
  saveCurrentShoppingList: mocks.saveCurrentShoppingList,
  startNewShoppingList: mocks.startNewShoppingList,
}));

vi.mock("@/lib/pwa/shopping-command-outbox", () => ({
  enqueueShoppingCommand: mocks.enqueueShoppingCommand,
  listShoppingCommands: mocks.listShoppingCommands,
  removeShoppingCommand: mocks.removeShoppingCommand,
  updateShoppingCommand: mocks.updateShoppingCommand,
}));

vi.mock("@/lib/pwa/offline-recipe-cache", () => ({
  loadOfflineShoppingListSnapshot: mocks.loadOfflineShoppingListSnapshot,
  saveOfflineShoppingListSnapshot: mocks.saveOfflineShoppingListSnapshot,
}));

const emptySnapshot = { recipes: [], checked: [], extras: [], plan: [] };
const storedList = {
  id: "00000000-0000-4000-8000-000000000080",
  resourceId: "user-1",
  revision: "0",
  scope: { type: "personal" as const },
  snapshot: emptySnapshot,
  createdAt: "2026-08-20T08:00:00.000Z",
  updatedAt: "2026-08-20T08:00:00.000Z",
};

const queuedCommand = {
  key: "user-1:00000000-0000-4000-8000-000000000090",
  commandId: "00000000-0000-4000-8000-000000000090",
  actorUserId: "user-1",
  resourceId: "user-1",
  householdId: null,
  listId: storedList.id,
  baseRevision: "0",
  command: {
    type: "set_checked" as const,
    itemType: "ingredient" as const,
    itemId: "garlic",
    checked: true,
  },
  outcome: "pending" as const,
  attempts: 0,
  nextAttemptAt: 0,
  createdAt: 1,
  updatedAt: 1,
};

function renderWithQueryClient(element: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>,
  );
  return { ...result, queryClient };
}

async function waitForInstalledList() {
  await waitFor(
    () => {
      const saved = JSON.parse(
        localStorage.getItem("recipe-shopping-list:v2:test-user") ?? "{}",
      ) as { listId?: string };
      expect(saved.listId).toBe(storedList.id);
    },
    { timeout: 5_000 },
  );
}

function StartNewButton() {
  const startNew = useStartNewShoppingList();
  return (
    <button type="button" onClick={startNew.start}>
      Start new
    </button>
  );
}

let statefulChildMounts = 0;

function StatefulStartNewButton() {
  const startNew = useStartNewShoppingList();
  const [view, setView] = useState("summary");
  const [mountNumber] = useState(() => {
    statefulChildMounts += 1;
    return statefulChildMounts;
  });
  return (
    <div>
      <p data-testid="current-view" data-mount={mountNumber}>
        Current view: {view}
      </p>
      <button type="button" onClick={() => setView("list")}>
        Show list
      </button>
      <button type="button" onClick={startNew.start}>
        Start new
      </button>
    </div>
  );
}

describe("ShoppingListBoundary", { timeout: 10_000 }, () => {
  it("advances overlapping checks from the revision acknowledged by a list save", async () => {
    let finishSave!: (list: StoredShoppingList) => void;
    let finishCheck!: (list: StoredShoppingList) => void;
    mocks.saveCurrentShoppingList.mockImplementationOnce(
      () =>
        new Promise<StoredShoppingList>((resolve) => {
          finishSave = resolve;
        }),
    );
    mocks.applyShoppingListCommand.mockImplementationOnce(
      () =>
        new Promise<StoredShoppingList>((resolve) => {
          finishCheck = resolve;
        }),
    );
    renderWithQueryClient(<ShoppingListBoundary>Ready</ShoppingListBoundary>);
    await screen.findByText("Ready");
    act(() => addExtra("Milk"));
    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledOnce(),
    );
    const snapshot = mocks.saveCurrentShoppingList.mock.calls[0]?.[2];
    act(() => toggleChecked("garlic"));
    await waitFor(() =>
      expect(mocks.enqueueShoppingCommand).toHaveBeenCalledOnce(),
    );
    expect(mocks.applyShoppingListCommand).not.toHaveBeenCalled();
    finishSave({ ...storedList, revision: "1", snapshot });
    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenCalledWith(
        expect.objectContaining({ baseRevision: "1" }),
      ),
    );
    act(() => toggleChecked("ginger"));
    await waitFor(() =>
      expect(mocks.enqueueShoppingCommand).toHaveBeenCalledTimes(2),
    );
    finishCheck({
      ...storedList,
      revision: "2",
      snapshot: { ...snapshot, checked: ["garlic"] },
    });
    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ baseRevision: "2" }),
      ),
    );
  });

  it("keeps the active screen mounted when authentication finishes", async () => {
    mocks.useSession.mockReturnValueOnce({ data: null, isPending: true });
    const client = new QueryClient();
    const tree = () => (
      <QueryClientProvider client={client}>
        <ShoppingSyncProvider>
          <input aria-label="Draft" />
        </ShoppingSyncProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    const input = screen.getByLabelText("Draft");
    view.rerender(tree());
    await waitFor(() =>
      expect(mocks.getCurrentShoppingList).toHaveBeenCalledOnce(),
    );
    expect(screen.getByLabelText("Draft")).toBe(input);
  });

  it("saves a reversal after an in-flight add and retries the reversal on reconnect", async () => {
    let finish!: (list: StoredShoppingList) => void;
    mocks.saveCurrentShoppingList
      .mockImplementationOnce(
        () =>
          new Promise<StoredShoppingList>((resolve) => {
            finish = resolve;
          }),
      )
      .mockRejectedValueOnce(new TypeError("offline"));
    renderWithQueryClient(
      <ShoppingSyncProvider>
        <RecipeShoppingListButton
          recipeSlug="rice"
          servings={3}
          userId="user-1"
        />
      </ShoppingSyncProvider>,
    );
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Add to shopping list" },
        { timeout: 5_000 },
      ),
    );
    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledOnce(),
    );
    fireEvent.click(screen.getByRole("button", { name: "On shopping list" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    finish({
      ...storedList,
      revision: "1",
      snapshot: { ...emptySnapshot, recipes: [{ slug: "rice", servings: 3 }] },
    });
    await screen.findByText(
      /latest shopping-list changes have not been saved/i,
    );
    expect(mocks.saveCurrentShoppingList).toHaveBeenNthCalledWith(
      2,
      storedList.id,
      "1",
      emptySnapshot,
    );
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledTimes(3),
    );
    expect(getShoppingListSnapshot().recipes).toEqual([]);
  });
  it("adds a recipe immediately and saves it through the session queue", async () => {
    renderWithQueryClient(
      <ShoppingSyncProvider>
        <RecipeShoppingListButton
          recipeSlug="rice"
          servings={3}
          userId="user-1"
        />
      </ShoppingSyncProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Add to shopping list" }),
    );
    expect(
      screen.getByRole("button", { name: "On shopping list" }),
    ).toBeVisible();
    expect(mocks.getCurrentShoppingList).toHaveBeenCalledOnce();
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
        storedList.id,
        "0",
        { ...emptySnapshot, recipes: [{ slug: "rice", servings: 3 }] },
      ),
    );
  });

  it("automatically retries an unsaved edit on reconnect", async () => {
    mocks.saveCurrentShoppingList.mockRejectedValueOnce(
      new TypeError("offline"),
    );
    renderWithQueryClient(<ShoppingListBoundary>Ready</ShoppingListBoundary>);
    await screen.findByText("Ready");
    act(() => addExtra("Bread"));
    await screen.findByText(
      /latest shopping-list changes have not been saved/i,
    );
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => {
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
  it("keeps a second edit queued while the first acknowledgement is in flight", async () => {
    let resolve!: (list: StoredShoppingList) => void;
    mocks.applyShoppingListCommand.mockImplementationOnce(
      () =>
        new Promise<StoredShoppingList>((done) => {
          resolve = done;
        }),
    );
    renderWithQueryClient(<ShoppingListBoundary>Ready</ShoppingListBoundary>);
    await screen.findByText("Ready");
    act(() => toggleChecked("garlic"));
    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenCalledOnce(),
    );
    act(() => toggleChecked("ginger"));
    await waitFor(() =>
      expect(mocks.enqueueShoppingCommand).toHaveBeenCalledTimes(2),
    );
    resolve({
      ...storedList,
      revision: "1",
      snapshot: { ...emptySnapshot, checked: ["garlic"] },
    });
    await waitFor(() =>
      expect(mocks.removeShoppingCommand).toHaveBeenCalledTimes(2),
    );
    expect(mocks.applyShoppingListCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        baseRevision: "1",
        command: expect.objectContaining({ itemId: "ginger" }),
      }),
    );
  });

  it("finishes a debounced edit after leaving Shopping", async () => {
    function Routes() {
      const [visible, setVisible] = useState(true);
      return (
        <ShoppingSyncProvider>
          {visible ? (
            <ShoppingListBoundary>
              <button
                type="button"
                onClick={() => {
                  addExtra("Bread");
                  setVisible(false);
                }}
              >
                Leave
              </button>
            </ShoppingListBoundary>
          ) : (
            <p>Recipes</p>
          )}
        </ShoppingSyncProvider>
      );
    }
    renderWithQueryClient(<Routes />);
    fireEvent.click(await screen.findByText("Leave"));
    expect(screen.getByText("Recipes")).toBeVisible();
    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledOnce(),
    );
  });
  beforeEach(() => {
    __resetShoppingListForTests();
    localStorage.clear();
    statefulChildMounts = 0;
    vi.clearAllMocks();
    mocks.useSession.mockReturnValue({
      data: { user: { id: "user-1" } },
      isPending: false,
    });
    mocks.loadOfflineShoppingListSnapshot.mockResolvedValue(null);
    mocks.listShoppingCommands.mockResolvedValue([]);
    mocks.saveOfflineShoppingListSnapshot.mockResolvedValue({
      status: "saved",
      savedAt: 1,
    });
    mocks.getCurrentShoppingList.mockResolvedValue(storedList);
    mocks.saveCurrentShoppingList.mockResolvedValue(storedList);
    mocks.startNewShoppingList.mockResolvedValue({
      ...storedList,
      id: "00000000-0000-4000-8000-000000000081",
    });
    mocks.applyShoppingListCommand.mockImplementation(
      async (request: {
        baseRevision: string;
        command: { itemId: string; checked: boolean };
      }) => ({
        ...storedList,
        revision: String(Number(request.baseRevision) + 1),
        snapshot: {
          ...emptySnapshot,
          checked: request.command.checked ? [request.command.itemId] : [],
        },
      }),
    );
    mocks.enqueueShoppingCommand.mockImplementation(async (command) => ({
      ...command,
      key: `${command.actorUserId}:${command.commandId}`,
      outcome: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: 1,
      updatedAt: 1,
    }));
    mocks.removeShoppingCommand.mockResolvedValue(undefined);
    mocks.updateShoppingCommand.mockImplementation(async (record, changes) => ({
      ...record,
      ...changes,
      updatedAt: 2,
    }));
  });

  it("restores the scoped shopping snapshot when the network is unavailable", async () => {
    const offlineList = {
      ...storedList,
      scope: {
        type: "household" as const,
        household: { id: "household-1", name: "Home" },
      },
      resourceId: "household-1",
      snapshot: {
        ...emptySnapshot,
        extras: [{ id: "extra-milk", text: "Milk", checked: false }],
      },
    };
    mocks.loadOfflineShoppingListSnapshot.mockResolvedValue({
      version: 2,
      key: "shopping-list:user-1",
      kind: "shopping-list",
      scope: {
        userId: "user-1",
        householdId: "household-1",
        resourceId: "household-1",
      },
      savedAt: 123,
      shoppingList: offlineList,
    });
    mocks.getCurrentShoppingList.mockRejectedValue(new Error("offline"));

    const { queryClient } = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List ready")).toBeInTheDocument();
    expect(getShoppingListSnapshot().extras).toEqual([
      { id: "extra-milk", text: "Milk", checked: false },
    ]);
    expect(
      queryClient.getQueryState([
        "recipes",
        "private",
        "user-1",
        "shopping-list",
      ])?.dataUpdatedAt,
    ).toBe(123);
    expect(mocks.saveOfflineShoppingListSnapshot).not.toHaveBeenCalled();
  });

  it("migrates an unscoped browser list into the server snapshot", async () => {
    mocks.saveCurrentShoppingList.mockResolvedValue({
      ...storedList,
      revision: "1",
      snapshot: {
        ...emptySnapshot,
        recipes: [{ slug: "tomato-soup" }],
        extras: [{ id: "extra-milk", text: "Milk", checked: false }],
      },
    });
    addRecipe("tomato-soup");
    addExtra("Milk");
    const { queryClient } = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List ready")).toBeInTheDocument();
    await waitForInstalledList();
    expect(getShoppingListSnapshot()).toMatchObject({
      recipes: [{ slug: "tomato-soup" }],
      extras: [expect.objectContaining({ text: "Milk" })],
    });

    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
          storedList.id,
          storedList.revision,
          expect.objectContaining({
            recipes: [{ slug: "tomato-soup" }],
            extras: [expect.objectContaining({ text: "Milk" })],
          }),
        ),
      { timeout: 5_000 },
    );
    expect(
      queryClient.getQueryData<StoredShoppingList>([
        "recipes",
        "private",
        "user-1",
        "shopping-list",
      ])?.revision,
    ).toBe("1");
  });

  it("saves a converted scoped device-only plan when the server list is empty", async () => {
    localStorage.setItem(
      "recipe-shopping-list:v2:test-user",
      JSON.stringify({
        version: 2,
        userId: "test-user",
        recipes: [],
        checked: [],
        extras: [],
        plan: [{ day: "mon", slot: "dinner", slug: "risotto" }],
        listId: storedList.id,
        revision: storedList.revision,
      }),
    );
    __resetShoppingListForTests();
    mocks.saveCurrentShoppingList.mockImplementation(
      (_listId, _revision, snapshot) =>
        Promise.resolve({ ...storedList, revision: "1", snapshot }),
    );

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>Plan ready</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("Plan ready")).toBeInTheDocument();
    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
          storedList.id,
          storedList.revision,
          expect.objectContaining({
            plan: [
              expect.objectContaining({
                id: "legacy-mon-dinner-risotto",
                recipeSlug: "risotto",
                status: "committed",
              }),
            ],
          }),
        ),
      { timeout: 5_000 },
    );
  });

  it("keeps a recipe-page addition and its servings when the shopping route mounts", async () => {
    const updatedList = {
      ...storedList,
      revision: "1",
      snapshot: {
        ...emptySnapshot,
        recipes: [{ slug: "weeknight", servings: 4 }],
      },
    };
    mocks.saveCurrentShoppingList.mockResolvedValue(updatedList);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const recipePage = render(
      <QueryClientProvider client={queryClient}>
        <RecipeShoppingListButton
          recipeSlug="weeknight"
          servings={4}
          userId="user-1"
        />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Add to shopping list" }),
    );
    expect(
      await screen.findByRole("button", { name: "On shopping list" }),
    ).toBeInTheDocument();
    expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
      storedList.id,
      storedList.revision,
      updatedList.snapshot,
    );
    recipePage.unmount();

    render(
      <QueryClientProvider client={queryClient}>
        <ShoppingListBoundary>
          <p>List ready</p>
        </ShoppingListBoundary>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("List ready")).toBeInTheDocument();
    expect(getShoppingListSnapshot().recipes).toEqual([
      { slug: "weeknight", servings: 4 },
    ]);
    expect(mocks.captureRecipeProductActivity).toHaveBeenCalledWith(
      "shopping_recipe_added",
      {
        recipe_slug: "weeknight",
        shopping_recipe_count: 1,
      },
    );
  });

  it("removes a recipe through the same server-backed action", async () => {
    const selectedList = {
      ...storedList,
      snapshot: {
        ...emptySnapshot,
        recipes: [{ slug: "weeknight" }],
      },
    };
    const updatedList = {
      ...selectedList,
      revision: "1",
      snapshot: emptySnapshot,
    };
    mocks.getCurrentShoppingList.mockResolvedValue(selectedList);
    mocks.saveCurrentShoppingList.mockResolvedValue(updatedList);
    renderWithQueryClient(
      <RecipeShoppingListButton
        recipeSlug="weeknight"
        servings={2}
        userId="user-1"
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "On shopping list" }),
    );

    expect(
      await screen.findByRole("button", { name: "Add to shopping list" }),
    ).toBeInTheDocument();
    expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
      storedList.id,
      storedList.revision,
      emptySnapshot,
    );
    expect(mocks.captureRecipeProductActivity).not.toHaveBeenCalled();
  });

  it("accepts a concurrent add without writing a duplicate", async () => {
    const remotelyUpdatedList = {
      ...storedList,
      revision: "1",
      snapshot: {
        ...emptySnapshot,
        recipes: [{ slug: "weeknight" }],
      },
    };
    mocks.getCurrentShoppingList
      .mockResolvedValueOnce(storedList)
      .mockResolvedValue(remotelyUpdatedList);
    renderWithQueryClient(
      <RecipeShoppingListButton
        recipeSlug="weeknight"
        servings={2}
        userId="user-1"
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Add to shopping list" }),
    );

    expect(
      await screen.findByRole("button", { name: "On shopping list" }),
    ).toBeInTheDocument();
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();
    expect(mocks.captureRecipeProductActivity).not.toHaveBeenCalled();
  });

  it("reports a conflicting recipe-page save and refreshes the list", async () => {
    mocks.saveCurrentShoppingList.mockRejectedValue(
      new ApiError("Shopping list changed", 409),
    );
    renderWithQueryClient(
      <RecipeShoppingListButton
        recipeSlug="weeknight"
        servings={2}
        userId="user-1"
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Add to shopping list" }),
    );

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "The recipe could not be added to your shopping list.",
      ),
    );
    expect(mocks.getCurrentShoppingList).toHaveBeenCalledTimes(3);
    expect(
      await screen.findByRole("button", { name: "Add to shopping list" }),
    ).toBeInTheDocument();
  });

  it("disables the recipe action when the shopping list cannot load", async () => {
    mocks.getCurrentShoppingList.mockRejectedValue(new Error("offline"));
    renderWithQueryClient(
      <RecipeShoppingListButton
        recipeSlug="weeknight"
        servings={2}
        userId="user-1"
      />,
    );

    expect(
      await screen.findByRole("button", { name: "Shopping list unavailable" }),
    ).toBeDisabled();
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();
  });

  it("saves a rapid check then uncheck against advancing revisions", async () => {
    mocks.applyShoppingListCommand
      .mockResolvedValueOnce({
        ...storedList,
        revision: "1",
        snapshot: { ...emptySnapshot, checked: ["garlic"] },
      })
      .mockResolvedValueOnce({
        ...storedList,
        revision: "2",
        snapshot: emptySnapshot,
      });
    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");

    act(() => toggleChecked("garlic"));
    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenCalledTimes(1),
    );
    act(() => toggleChecked("garlic"));

    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          baseRevision: "1",
          command: expect.objectContaining({
            itemId: "garlic",
            checked: false,
          }),
        }),
      ),
    );
    expect(getShoppingListSnapshot().checked).toEqual([]);
  });

  it("keeps a checklist command durable until its acknowledgement", async () => {
    let acknowledge: ((list: StoredShoppingList) => void) | undefined;
    mocks.applyShoppingListCommand.mockImplementation(
      () =>
        new Promise<StoredShoppingList>((resolve) => {
          acknowledge = resolve;
        }),
    );
    const view = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");

    act(() => toggleChecked("garlic"));

    await waitFor(() =>
      expect(mocks.enqueueShoppingCommand).toHaveBeenCalledOnce(),
    );
    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenCalledOnce(),
    );
    expect(mocks.removeShoppingCommand).not.toHaveBeenCalled();
    expect(screen.queryByText(/waiting to sync/)).not.toBeInTheDocument();

    view.unmount();
    acknowledge?.({
      ...storedList,
      revision: "1",
      snapshot: { ...emptySnapshot, checked: ["garlic"] },
    });
  });

  it("replays the same command after an acknowledgement is interrupted", async () => {
    const acknowledged = {
      ...storedList,
      revision: "1",
      snapshot: { ...emptySnapshot, checked: ["garlic"] },
    };
    mocks.listShoppingCommands.mockResolvedValue([queuedCommand]);
    mocks.getCurrentShoppingList.mockResolvedValue(acknowledged);
    mocks.applyShoppingListCommand.mockResolvedValue(acknowledged);

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List restored</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List restored")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.applyShoppingListCommand).toHaveBeenCalledWith({
        commandId: queuedCommand.commandId,
        listId: queuedCommand.listId,
        baseRevision: queuedCommand.baseRevision,
        command: queuedCommand.command,
      }),
    );
    await waitFor(() =>
      expect(mocks.removeShoppingCommand).toHaveBeenCalledWith(
        "user-1",
        queuedCommand.commandId,
      ),
    );
    expect(getShoppingListSnapshot().checked).toEqual(["garlic"]);
  });

  it("does not replace a newer list with an older command receipt", async () => {
    const newerList = {
      ...storedList,
      revision: "2",
      snapshot: {
        ...emptySnapshot,
        checked: ["garlic"],
        extras: [{ id: "extra-bread", text: "Bread", checked: false }],
      },
    };
    const recordedResult = {
      ...storedList,
      revision: "1",
      snapshot: { ...emptySnapshot, checked: ["garlic"] },
    };
    mocks.listShoppingCommands.mockResolvedValue([queuedCommand]);
    mocks.getCurrentShoppingList.mockResolvedValue(newerList);
    mocks.applyShoppingListCommand.mockResolvedValue(recordedResult);

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List restored</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List restored")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.removeShoppingCommand).toHaveBeenCalledWith(
        "user-1",
        queuedCommand.commandId,
      ),
    );
    expect(getShoppingListSnapshot()).toMatchObject({
      checked: ["garlic"],
      extras: [{ id: "extra-bread", text: "Bread", checked: false }],
    });
  });

  it("preserves a local extra while replaying an offline checklist command", async () => {
    let online = false;
    const onlineSpy = vi
      .spyOn(navigator, "onLine", "get")
      .mockImplementation(() => online);
    mocks.saveCurrentShoppingList.mockRejectedValue(new Error("offline"));

    try {
      renderWithQueryClient(
        <ShoppingListBoundary>
          <p>List ready</p>
        </ShoppingListBoundary>,
      );
      await screen.findByText("List ready");
      await waitForInstalledList();

      act(() => addExtra("Milk"));
      await waitFor(() =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
          storedList.id,
          storedList.revision,
          expect.objectContaining({
            extras: [expect.objectContaining({ text: "Milk" })],
          }),
        ),
      );

      act(() => toggleChecked("garlic"));
      await waitFor(() =>
        expect(mocks.enqueueShoppingCommand).toHaveBeenCalledOnce(),
      );
      expect(mocks.applyShoppingListCommand).not.toHaveBeenCalled();

      expect(await screen.findByText(/waiting to sync/)).toBeInTheDocument();
      online = true;
      act(() => globalThis.dispatchEvent(new Event("online")));

      await waitFor(() =>
        expect(mocks.removeShoppingCommand).toHaveBeenCalledOnce(),
      );
      expect(getShoppingListSnapshot()).toMatchObject({
        checked: ["garlic"],
        extras: [expect.objectContaining({ text: "Milk" })],
      });
    } finally {
      onlineSpy.mockRestore();
    }
  });

  it("opens Sync status from the conflict toast and offers the server version", async () => {
    const { toast } = await vi.importActual<typeof import("sonner")>("sonner");
    mocks.toastError.mockImplementationOnce(toast.error);
    mocks.applyShoppingListCommand.mockRejectedValue(
      new ApiError(
        "The shopping list changed while this command was offline",
        409,
      ),
    );
    renderWithQueryClient(
      <RecipeNotices>
        <RecipeSyncButton />
        <ShoppingListBoundary>
          <p>List ready</p>
        </ShoppingListBoundary>
        <Toaster />
      </RecipeNotices>,
    );
    await screen.findByText("List ready");

    act(() => toggleChecked("garlic"));

    const syncButton = screen.getByRole("button", { name: "Sync status" });
    expect(syncButton).toHaveAttribute("aria-expanded", "false");
    const toastAction = await screen.findByRole(
      "button",
      { name: "Open Sync status" },
      { timeout: 5_000 },
    );
    act(() => toastAction.focus());
    fireEvent.click(toastAction);
    expect(syncButton).toHaveAttribute("aria-expanded", "true");
    expect(syncButton).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("needs attention");
    act(() => addExtra("Keep this local edit"));
    fireEvent.click(screen.getByRole("button", { name: "Use server version" }));
    await waitFor(() => expect(mocks.removeShoppingCommand).toHaveBeenCalled());
    expect(getShoppingListSnapshot().checked).toEqual([]);
    expect(getShoppingListSnapshot().extras[0]?.text).toBe(
      "Keep this local edit",
    );
  });

  it("does not resave a change received from another tab", async () => {
    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");
    await waitForInstalledList();
    mocks.saveCurrentShoppingList.mockClear();

    act(() => {
      globalThis.dispatchEvent(
        new StorageEvent("storage", {
          key: "recipe-shopping-list:v2:test-user",
          newValue: JSON.stringify({
            version: 2,
            userId: "test-user",
            ...emptySnapshot,
            checked: ["garlic"],
            listId: storedList.id,
            resourceId: storedList.resourceId,
          }),
        }),
      );
    });

    await waitFor(
      () => expect(getShoppingListSnapshot().checked).toEqual(["garlic"]),
      { timeout: 5_000 },
    );
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();
  });

  it("refreshes the revision before saving a cross-tab change", async () => {
    const remoteList = {
      ...storedList,
      revision: "1",
      snapshot: {
        ...emptySnapshot,
        extras: [{ id: "extra-bread", text: "Bread", checked: false }],
      },
    };
    mocks.getCurrentShoppingList
      .mockResolvedValueOnce(storedList)
      .mockResolvedValue(remoteList);
    mocks.saveCurrentShoppingList.mockResolvedValue({
      ...remoteList,
      revision: "2",
    });
    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");

    act(() => {
      globalThis.dispatchEvent(
        new StorageEvent("storage", {
          key: "recipe-shopping-list:v2:test-user",
          newValue: JSON.stringify({
            version: 2,
            userId: "test-user",
            ...remoteList.snapshot,
            listId: storedList.id,
            resourceId: storedList.resourceId,
          }),
        }),
      );
    });
    await waitFor(
      () => expect(mocks.getCurrentShoppingList).toHaveBeenCalledTimes(2),
      { timeout: 2_000 },
    );
    act(() => addExtra("Milk"));

    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
          storedList.id,
          "1",
          expect.objectContaining({
            extras: expect.arrayContaining([
              expect.objectContaining({ text: "Bread" }),
              expect.objectContaining({ text: "Milk" }),
            ]),
          }),
        ),
      { timeout: 2_000 },
    );
  });

  it("rebases a local edit and retries after a revision conflict", async () => {
    const remoteList = {
      ...storedList,
      revision: "1",
      snapshot: {
        ...emptySnapshot,
        extras: [{ id: "extra-bread", text: "Bread", checked: false }],
      },
    };
    mocks.getCurrentShoppingList
      .mockResolvedValueOnce(storedList)
      .mockResolvedValue(remoteList);
    mocks.saveCurrentShoppingList
      .mockRejectedValueOnce(new ApiError("conflict", 409))
      .mockResolvedValueOnce({ ...remoteList, revision: "2" });
    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");

    act(() => addExtra("Milk"));

    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenNthCalledWith(
          2,
          storedList.id,
          "1",
          expect.objectContaining({
            extras: expect.arrayContaining([
              expect.objectContaining({ text: "Bread" }),
              expect.objectContaining({ text: "Milk" }),
            ]),
          }),
        ),
      { timeout: 5_000 },
    );
  });

  it("ignores browser storage owned by another shopping list", async () => {
    localStorage.setItem(
      "recipe-shopping-list:v2:test-user",
      JSON.stringify({
        version: 2,
        userId: "test-user",
        recipes: [{ slug: "private-recipe" }],
        checked: [],
        extras: [],
        listId: "other-list",
        revision: "3",
      }),
    );
    __resetShoppingListForTests();

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );

    await screen.findByText("List ready");
    expect(getShoppingListSnapshot()).toEqual(emptySnapshot);
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();
  });

  it("loads the server list when browser storage is unavailable", async () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementationOnce(() => {
        throw new DOMException("storage unavailable");
      });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("storage unavailable");
      });

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List ready")).toBeInTheDocument();
    expect(getShoppingListSnapshot()).toEqual(emptySnapshot);
    getItem.mockRestore();
    setItem.mockRestore();
  });

  it("recovers a failed save from browser storage after remount", async () => {
    mocks.saveCurrentShoppingList.mockRejectedValueOnce(new Error("offline"));
    const firstView = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");

    act(() => addExtra("Milk"));

    expect(
      await screen.findByText(
        /latest shopping-list changes have not been saved/i,
        {},
        { timeout: 3_000 },
      ),
    ).toBeInTheDocument();
    expect(getShoppingListSnapshot().extras).toEqual([
      expect.objectContaining({ text: "Milk" }),
    ]);

    const cached = getShoppingListSnapshot();
    firstView.unmount();
    __resetShoppingListForTests();
    mocks.saveCurrentShoppingList.mockResolvedValue({
      ...storedList,
      revision: "1",
      snapshot: cached,
    });

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List recovered</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List recovered")).toBeInTheDocument();
    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenNthCalledWith(
          2,
          storedList.id,
          storedList.revision,
          expect.objectContaining({
            extras: [expect.objectContaining({ text: "Milk" })],
          }),
        ),
      { timeout: 5_000 },
    );
  });

  it("keeps a remote removal while recovering an unsaved local edit", async () => {
    const removedRecipe = { slug: "removed-remotely" };
    const localRecipe = { slug: "added-locally" };
    const confirmed = {
      ...emptySnapshot,
      recipes: [removedRecipe],
    };
    localStorage.setItem(
      "recipe-shopping-list:v2:test-user",
      JSON.stringify({
        version: 2,
        userId: "test-user",
        ...confirmed,
        recipes: [removedRecipe, localRecipe],
        listId: storedList.id,
        revision: "1",
        confirmedSnapshot: confirmed,
        hasUnsavedChanges: true,
      }),
    );
    const remoteList = {
      ...storedList,
      revision: "2",
      snapshot: emptySnapshot,
    };
    mocks.getCurrentShoppingList.mockResolvedValue(remoteList);
    mocks.saveCurrentShoppingList.mockResolvedValue({
      ...remoteList,
      revision: "3",
      snapshot: {
        ...emptySnapshot,
        recipes: [localRecipe],
      },
    });

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List recovered</p>
      </ShoppingListBoundary>,
    );

    expect(await screen.findByText("List recovered")).toBeInTheDocument();
    expect(getShoppingListSnapshot().recipes).toEqual([localRecipe]);
    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
          storedList.id,
          remoteList.revision,
          expect.objectContaining({ recipes: [localRecipe] }),
        ),
      { timeout: 5_000 },
    );
  });

  it("clears immediately, then archives the loaded list", async () => {
    let finishStarting: ((list: StoredShoppingList) => void) | undefined;
    mocks.startNewShoppingList.mockImplementation(
      () =>
        new Promise<StoredShoppingList>((resolve) => {
          finishStarting = resolve;
        }),
    );
    renderWithQueryClient(
      <ShoppingListBoundary>
        <StartNewButton />
      </ShoppingListBoundary>,
    );
    await screen.findByRole("button", { name: "Start new" });
    act(() => {
      addExtra("Milk");
      savePlannedMeal({
        id: "meal-1",
        kind: "recipe",
        status: "candidate",
        recipeSlug: "risotto",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Start new" }));

    expect(getShoppingListSnapshot()).toEqual({
      recipes: [],
      checked: [],
      extras: [],
      plan: [expect.objectContaining({ id: "meal-1" })],
    });
    expect(
      JSON.parse(
        localStorage.getItem("recipe-shopping-list:v2:test-user") ?? "{}",
      ),
    ).toEqual(
      expect.objectContaining({
        extras: [expect.objectContaining({ text: "Milk" })],
        listId: storedList.id,
      }),
    );
    await waitFor(() =>
      expect(mocks.startNewShoppingList).toHaveBeenCalledWith(
        storedList.id,
        storedList.revision,
        expect.objectContaining({
          extras: [expect.objectContaining({ text: "Milk" })],
          plan: [expect.objectContaining({ id: "meal-1" })],
        }),
      ),
    );
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();

    act(() =>
      finishStarting?.({
        ...storedList,
        id: "00000000-0000-4000-8000-000000000081",
        snapshot: {
          ...emptySnapshot,
          plan: getShoppingListSnapshot().plan,
        },
      }),
    );
    await waitFor(() =>
      expect(getShoppingListSnapshot()).toEqual({
        recipes: [],
        checked: [],
        extras: [],
        plan: [expect.objectContaining({ id: "meal-1" })],
      }),
    );
  });

  it("keeps child view state while installing the replacement list", async () => {
    const nextListId = "00000000-0000-4000-8000-000000000081";
    renderWithQueryClient(
      <ShoppingListBoundary>
        <StatefulStartNewButton />
      </ShoppingListBoundary>,
    );
    await screen.findByRole("button", { name: "Show list" });
    fireEvent.click(screen.getByRole("button", { name: "Show list" }));
    expect(screen.getByTestId("current-view")).toHaveTextContent(
      "Current view: list",
    );
    act(() => addExtra("Milk"));

    fireEvent.click(screen.getByRole("button", { name: "Start new" }));

    await waitFor(() => {
      const stored = JSON.parse(
        localStorage.getItem("recipe-shopping-list:v2:test-user") ?? "{}",
      ) as { listId?: string };
      expect(stored.listId).toBe(nextListId);
    });
    expect(screen.getByTestId("current-view")).toHaveTextContent(
      "Current view: list",
    );
    expect(screen.getByTestId("current-view")).toHaveAttribute(
      "data-mount",
      "1",
    );
  });

  it("carries unsaved edits into a replacement list without dropping remote items", async () => {
    const nextList = {
      ...storedList,
      id: "00000000-0000-4000-8000-000000000081",
      snapshot: {
        ...emptySnapshot,
        extras: [{ id: "extra-bread", text: "Bread", checked: false }],
      },
    };
    const { queryClient } = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");
    act(() => addExtra("Milk"));

    act(() => {
      queryClient.setQueryData(
        ["recipes", "private", "user-1", "shopping-list"],
        nextList,
      );
    });

    await waitFor(
      () =>
        expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
          nextList.id,
          nextList.revision,
          expect.objectContaining({
            extras: expect.arrayContaining([
              expect.objectContaining({ text: "Bread" }),
              expect.objectContaining({ text: "Milk" }),
            ]),
          }),
        ),
      { timeout: 2_000 },
    );
  });

  it("archives against the revision from a save already in flight", async () => {
    let finishSaving: ((list: StoredShoppingList) => void) | undefined;
    mocks.saveCurrentShoppingList.mockImplementation(
      () =>
        new Promise<StoredShoppingList>((resolve) => {
          finishSaving = resolve;
        }),
    );
    renderWithQueryClient(
      <ShoppingListBoundary>
        <StartNewButton />
      </ShoppingListBoundary>,
    );
    await screen.findByRole("button", { name: "Start new" });
    act(() => addExtra("Milk"));
    await waitFor(
      () => expect(mocks.saveCurrentShoppingList).toHaveBeenCalledOnce(),
      { timeout: 5_000 },
    );

    fireEvent.click(screen.getByRole("button", { name: "Start new" }));

    expect(getShoppingListSnapshot().extras).toEqual([]);
    expect(mocks.startNewShoppingList).not.toHaveBeenCalled();

    act(() =>
      finishSaving?.({
        ...storedList,
        revision: "1",
        snapshot:
          mocks.saveCurrentShoppingList.mock.calls[0]?.[2] ?? emptySnapshot,
      }),
    );
    await waitFor(() =>
      expect(mocks.startNewShoppingList).toHaveBeenCalledWith(
        storedList.id,
        "1",
        expect.objectContaining({
          extras: [expect.objectContaining({ text: "Milk" })],
        }),
      ),
    );
  });

  it("keeps a replacement list when the previous list finishes saving", async () => {
    let finishSaving: ((list: StoredShoppingList) => void) | undefined;
    mocks.saveCurrentShoppingList.mockImplementation(
      () =>
        new Promise<StoredShoppingList>((resolve) => {
          finishSaving = resolve;
        }),
    );
    const { queryClient } = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");
    act(() => addExtra("Milk"));
    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledOnce(),
    );

    const { recipes, checked, extras } = getShoppingListSnapshot();
    const nextList = {
      ...storedList,
      id: "00000000-0000-4000-8000-000000000081",
      snapshot: { recipes, checked, extras, plan: [] },
    };
    act(() => {
      queryClient.setQueryData(
        ["recipes", "private", "user-1", "shopping-list"],
        nextList,
      );
    });
    await waitFor(() =>
      expect(
        JSON.parse(
          localStorage.getItem("recipe-shopping-list:v2:test-user") ?? "{}",
        ),
      ).toEqual(expect.objectContaining({ listId: nextList.id })),
    );

    act(() =>
      finishSaving?.({
        ...storedList,
        revision: "1",
        snapshot:
          mocks.saveCurrentShoppingList.mock.calls[0]?.[2] ?? emptySnapshot,
      }),
    );

    await waitFor(() =>
      expect(
        queryClient.getQueryData<StoredShoppingList>([
          "recipes",
          "private",
          "user-1",
          "shopping-list",
        ])?.id,
      ).toBe(nextList.id),
    );
  });

  it("restores the previous list when starting a new one fails", async () => {
    mocks.startNewShoppingList.mockRejectedValue(new Error("offline"));
    renderWithQueryClient(
      <ShoppingListBoundary>
        <StartNewButton />
      </ShoppingListBoundary>,
    );
    await screen.findByRole("button", { name: "Start new" });
    act(() => addExtra("Milk"));

    fireEvent.click(screen.getByRole("button", { name: "Start new" }));

    expect(getShoppingListSnapshot().extras).toEqual([]);
    await waitFor(() =>
      expect(getShoppingListSnapshot().extras).toEqual([
        expect.objectContaining({ text: "Milk" }),
      ]),
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(mocks.saveCurrentShoppingList).not.toHaveBeenCalled();
  });

  it("does not overwrite local edits when the loaded list refetches", async () => {
    const { queryClient } = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");

    act(() => addExtra("Milk"));
    act(() => {
      queryClient.setQueryData(
        ["recipes", "private", "user-1", "shopping-list"],
        { ...storedList, revision: "1" },
      );
    });

    expect(getShoppingListSnapshot().extras).toEqual([
      expect.objectContaining({ text: "Milk" }),
    ]);
  });

  it("restores the saved cache after a stale refetch", async () => {
    mocks.saveCurrentShoppingList.mockResolvedValue({
      ...storedList,
      revision: "1",
      snapshot: { ...emptySnapshot, checked: ["garlic"] },
    });
    const { queryClient } = renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );
    await screen.findByText("List ready");
    await waitForInstalledList();

    act(() => toggleChecked("garlic"));
    await waitFor(() =>
      expect(
        queryClient.getQueryData<StoredShoppingList>([
          "recipes",
          "private",
          "user-1",
          "shopping-list",
        ])?.revision,
      ).toBe("1"),
    );
    mocks.saveCurrentShoppingList.mockClear();

    act(() => {
      queryClient.setQueryData(
        ["recipes", "private", "user-1", "shopping-list"],
        storedList,
      );
    });

    await waitFor(() =>
      expect(
        queryClient.getQueryData<StoredShoppingList>([
          "recipes",
          "private",
          "user-1",
          "shopping-list",
        ]),
      ).toEqual(
        expect.objectContaining({
          revision: "1",
          snapshot: expect.objectContaining({ checked: ["garlic"] }),
        }),
      ),
    );

    act(() => addExtra("Milk"));

    await waitFor(() =>
      expect(mocks.saveCurrentShoppingList).toHaveBeenCalledWith(
        storedList.id,
        "1",
        expect.objectContaining({
          checked: ["garlic"],
          extras: [expect.objectContaining({ text: "Milk" })],
        }),
      ),
    );
  });

  it("shows a load error instead of an editable local list", async () => {
    mocks.getCurrentShoppingList.mockRejectedValue(new Error("offline"));

    renderWithQueryClient(
      <ShoppingListBoundary>
        <p>List ready</p>
      </ShoppingListBoundary>,
    );

    expect(
      await screen.findByText("Your shopping list could not be loaded."),
    ).toBeInTheDocument();
    expect(screen.queryByText("List ready")).not.toBeInTheDocument();
  });
});
