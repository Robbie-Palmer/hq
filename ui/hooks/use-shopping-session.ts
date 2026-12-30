"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import type { ShoppingListScope } from "@/lib/api/shopping-lists";
import {
  getServerShoppingListSnapshot,
  getShoppingListSnapshot,
  subscribeShoppingList,
} from "@/lib/shopping/shoppingListStore";

export type SyncState = {
  scope?: ShoppingListScope;
  error: boolean;
  retry: () => void;
};
export const ShoppingSyncContext = createContext<SyncState | null>(null);

export function useShoppingSession() {
  const session = useContext(ShoppingSyncContext);
  const recipes = useSyncExternalStore(
    subscribeShoppingList,
    () => getShoppingListSnapshot().recipes,
    () => getServerShoppingListSnapshot().recipes,
  );
  return (
    session && {
      ...session,
      recipes: session.scope
        ? recipes
        : getServerShoppingListSnapshot().recipes,
    }
  );
}
