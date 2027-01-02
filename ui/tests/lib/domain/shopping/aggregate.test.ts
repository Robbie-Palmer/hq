import { describe, expect, it } from "vitest";
import {
  recipeRecordsToShoppingRecipes,
  type ShoppingRecipe,
} from "@/lib/api/shopping";
import type { RecipeIngredientView } from "@/lib/domain/recipe";
import {
  aggregateShoppingList,
  type SelectedRecipe,
} from "@/lib/domain/shopping/aggregate";

function ing(
  ingredient: string,
  overrides: Partial<RecipeIngredientView> = {},
): RecipeIngredientView {
  return {
    ingredient,
    name: ingredient.replace(/-/g, " "),
    ...overrides,
  };
}

function recipe(
  slug: string,
  ingredients: RecipeIngredientView[],
  servings = 4,
): ShoppingRecipe {
  return {
    slug,
    title: slug,
    servings,
    cuisine: [],
    ingredients,
  };
}

function select(recipe: ShoppingRecipe, scale = 1): SelectedRecipe {
  return { recipe, scale };
}

function lineFor(
  lines: ReturnType<typeof aggregateShoppingList>,
  slug: string,
) {
  const line = lines.find((l) => l.ingredient === slug);
  if (!line) throw new Error(`no line for ${slug}`);
  return line;
}

describe("aggregateShoppingList", () => {
  it("uses database catalog categories to sort saved recipe ingredients into aisles", () => {
    const title = "Soup and Bread";
    const date = "2026-07-22";
    const source = "Serve @celery sticks{2} with @wheaten bread{}.";
    const savedRecipes = recipeRecordsToShoppingRecipes(
      [
        {
          slug: "soup-and-bread",
          title,
          description: null,
          visibility: "private",
          createdAt: date,
          updatedAt: date,
          body: JSON.stringify({
            version: 1,
            source,
            recipe: {
              title,
              description: "A light lunch.",
              date,
              cuisine: [],
              servings: 2,
              tags: [],
              ingredientGroups: [
                {
                  items: [
                    { ingredient: "celery-sticks", amount: 2 },
                    { ingredient: "wheaten-bread" },
                  ],
                },
              ],
              instructions: ["Serve together."],
              cookware: [],
              cookBody: source,
            },
          }),
        },
      ],
      [
        { slug: "celery-sticks", name: "celery sticks", category: "vegetable" },
        { slug: "wheaten-bread", name: "wheaten bread", category: "grain" },
      ],
    );

    const lines = aggregateShoppingList(
      savedRecipes.map((savedRecipe) => select(savedRecipe)),
    );
    expect(lineFor(lines, "celery-sticks").aisle).toBe("produce");
    expect(lineFor(lines, "wheaten-bread").aisle).toBe("bakery-grains");
  });

  it("sums the same ingredient across recipes when units match", () => {
    const lines = aggregateShoppingList([
      select(recipe("a", [ing("garlic", { amount: 2, unit: "clove" })])),
      select(recipe("b", [ing("garlic", { amount: 3, unit: "clove" })])),
    ]);
    const garlic = lineFor(lines, "garlic");
    expect(garlic.quantities).toEqual([{ amount: 5, unit: "clove" }]);
    expect(garlic.recipes.map((r) => r.slug)).toEqual(["a", "b"]);
  });

  it("does not merge salted and unsalted butter", () => {
    const lines = aggregateShoppingList([
      select(
        recipe("savoury", [ing("salted-butter", { amount: 100, unit: "g" })]),
      ),
      select(
        recipe("baking", [ing("unsalted-butter", { amount: 200, unit: "g" })]),
      ),
    ]);

    expect(lines.map((line) => line.ingredient)).toEqual([
      "salted-butter",
      "unsalted-butter",
    ]);
  });

  it("sums compatible units by converting to a base unit", () => {
    const lines = aggregateShoppingList([
      select(recipe("a", [ing("pasta", { amount: 300, unit: "g" })])),
      select(recipe("b", [ing("pasta", { amount: 0.3, unit: "kg" })])),
    ]);
    expect(lineFor(lines, "pasta").quantities).toEqual([
      { amount: 600, unit: "g" },
    ]);
  });

  it("folds spoon measures into the volume base unit", () => {
    const lines = aggregateShoppingList([
      select(recipe("a", [ing("oil", { amount: 1, unit: "tbsp" })])),
      select(recipe("b", [ing("oil", { amount: 1, unit: "tsp" })])),
    ]);
    // 15ml + 5ml
    expect(lineFor(lines, "oil").quantities).toEqual([
      { amount: 20, unit: "ml" },
    ]);
  });

  it("keeps incompatible units in separate buckets rather than throwing", () => {
    const lines = aggregateShoppingList([
      select(recipe("a", [ing("tomato", { amount: 1, unit: "tin" })])),
      select(recipe("b", [ing("tomato", { amount: 400, unit: "g" })])),
    ]);
    const tomato = lineFor(lines, "tomato");
    // dimensional (g) sorts before discrete (tin)
    expect(tomato.quantities).toEqual([
      { amount: 400, unit: "g" },
      { amount: 1, unit: "tin" },
    ]);
  });

  it("scales amounts by the per-recipe multiplier", () => {
    const lines = aggregateShoppingList([
      select(recipe("a", [ing("chicken", { amount: 600, unit: "g" })], 4), 2),
    ]);
    expect(lineFor(lines, "chicken").quantities).toEqual([
      { amount: 1200, unit: "g" },
    ]);
  });

  it("treats presence-only tags as no quantity but records the recipe", () => {
    const lines = aggregateShoppingList([select(recipe("a", [ing("salt")]))]);
    const salt = lineFor(lines, "salt");
    expect(salt.quantities).toEqual([]);
    expect(salt.recipes).toHaveLength(1);
  });

  it("keeps a quantified amount even when another recipe tags it bare", () => {
    const lines = aggregateShoppingList([
      select(recipe("a", [ing("basil")])),
      select(recipe("b", [ing("basil", { amount: 1, unit: "bag" })])),
    ]);
    expect(lineFor(lines, "basil").quantities).toEqual([
      { amount: 1, unit: "bag" },
    ]);
  });

  it("assigns an aisle from the ingredient category", () => {
    const lines = aggregateShoppingList([
      select(
        recipe("a", [
          ing("chicken", { amount: 1, unit: "piece", category: "protein" }),
          ing("onion", { amount: 1, unit: "piece", category: "vegetable" }),
          // Cooking liquids (stock, wine…) belong with cooking staples, not on
          // a "drinks" aisle where they read oddly.
          ing("chicken-stock", { amount: 500, unit: "ml", category: "liquid" }),
        ]),
      ),
    ]);
    expect(lineFor(lines, "chicken").aisle).toBe("meat-fish");
    expect(lineFor(lines, "onion").aisle).toBe("produce");
    expect(lineFor(lines, "chicken-stock").aisle).toBe("tins-cooking");
  });
});
