"use client";

import { Button } from "@hq/ui/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, ShoppingBasket } from "lucide-react";
import { toast } from "sonner";
import { useShoppingSession } from "@/hooks/use-shopping-session";
import { captureRecipeProductActivity } from "@/lib/analytics/recipe-product";
import { isApiError } from "@/lib/api/http";
import { saveCurrentShoppingList } from "@/lib/api/shopping-lists";
import { recipeQueryKeys } from "@/lib/query/recipe-query-keys";
import { shoppingListQuery } from "@/lib/query/shopping-list-queries";
import {
  getShoppingListSnapshot,
  installShoppingListSnapshot,
  setSelectedRecipes,
} from "@/lib/shopping/shoppingListStore";

function useStandaloneShoppingMutation(userId: string, recipeSlug: string) {
  const queryClient = useQueryClient();
  const queryKey = recipeQueryKeys.shoppingList(userId);
  return useMutation({
    mutationFn: async ({
      add,
      selectedServings,
    }: {
      add: boolean;
      selectedServings: number;
    }) => {
      const latest = await queryClient.fetchQuery({
        ...shoppingListQuery(userId),
        staleTime: 0,
      });
      const isAlreadySelected = latest.snapshot.recipes.some(
        (recipe) => recipe.slug === recipeSlug,
      );
      if (isAlreadySelected === add) {
        return { updated: latest, changed: false };
      }
      const recipes = add
        ? [
            ...latest.snapshot.recipes,
            { slug: recipeSlug, servings: selectedServings },
          ]
        : latest.snapshot.recipes.filter(
            (recipe) => recipe.slug !== recipeSlug,
          );
      return {
        updated: await saveCurrentShoppingList(latest.id, latest.revision, {
          ...latest.snapshot,
          recipes,
        }),
        changed: true,
      };
    },
    onSuccess: ({ updated, changed }, { add }) => {
      queryClient.setQueryData(queryKey, updated);
      installShoppingListSnapshot(
        updated.snapshot,
        updated.id,
        "install",
        true,
        updated.revision,
      );
      if (add && changed) {
        captureRecipeProductActivity("shopping_recipe_added", {
          recipe_slug: recipeSlug,
          shopping_recipe_count: updated.snapshot.recipes.length,
        });
      }
    },
    onError: (error, { add }) => {
      if (isApiError(error) && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey });
      }
      toast.error(
        add
          ? "The recipe could not be added to your shopping list."
          : "The recipe could not be removed from your shopping list.",
      );
    },
  });
}

export function RecipeShoppingListButton({
  recipeSlug,
  servings,
  userId,
}: Readonly<{ recipeSlug: string; servings: number; userId: string }>) {
  const session = useShoppingSession();
  const current = useQuery({ ...shoppingListQuery(userId), enabled: !session });
  const loading = session
    ? !session.scope && !session.error
    : current.isPending;
  const unavailable = session
    ? session.error
    : current.isError && !current.data;
  const isOnShoppingList =
    (session?.recipes ?? current.data?.snapshot.recipes)?.some(
      (recipe) => recipe.slug === recipeSlug,
    ) ?? false;
  const mutation = useStandaloneShoppingMutation(userId, recipeSlug);
  const isLoading = loading || mutation.isPending;
  const label = (() => {
    if (unavailable) return "Shopping list unavailable";
    if (loading) return "Loading shopping list";
    if (mutation.isPending) {
      return isOnShoppingList ? "Removing..." : "Adding...";
    }
    return isOnShoppingList ? "On shopping list" : "Add to shopping list";
  })();
  const icon = (() => {
    if (isLoading) return <Loader2 className="size-5 animate-spin" />;
    if (isOnShoppingList) return <Check className="size-5" />;
    return <ShoppingBasket className="size-5" />;
  })();

  return (
    <Button
      type="button"
      size="lg"
      variant="outline"
      disabled={isLoading || unavailable}
      aria-pressed={isOnShoppingList}
      onClick={() => {
        if (!session) {
          mutation.mutate({
            add: !isOnShoppingList,
            selectedServings: servings,
          });
          return;
        }
        const currentRecipes = getShoppingListSnapshot().recipes;
        const recipes = isOnShoppingList
          ? currentRecipes.filter((recipe) => recipe.slug !== recipeSlug)
          : [...currentRecipes, { slug: recipeSlug, servings }];
        setSelectedRecipes(recipes);
        if (!isOnShoppingList)
          captureRecipeProductActivity("shopping_recipe_added", {
            recipe_slug: recipeSlug,
            shopping_recipe_count: recipes.length,
          });
      }}
      className={
        isOnShoppingList
          ? "w-full border-[var(--sage)] bg-[var(--sage)]/10 text-[var(--sage)] hover:bg-[var(--sage)]/15 sm:w-auto"
          : "w-full border-[var(--line-strong)] text-[var(--ink-2)] hover:border-[var(--terracotta)] hover:text-[var(--terracotta)] sm:w-auto"
      }
    >
      {icon}
      {label}
    </Button>
  );
}
