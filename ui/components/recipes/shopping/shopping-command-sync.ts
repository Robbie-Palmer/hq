"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError } from "@/lib/api/http";
import {
  applyShoppingListCommand,
  type ShoppingListContents,
  type StoredShoppingList,
} from "@/lib/api/shopping-lists";
import {
  enqueueShoppingCommand,
  removeShoppingCommand,
  type ShoppingCommandOutboxRecord,
  updateShoppingCommand,
} from "@/lib/pwa/shopping-command-outbox";
import { recipeQueryKeys } from "@/lib/query/recipe-query-keys";
import { mergeLocalShoppingListChanges } from "@/lib/shopping/mergeShoppingListChanges";
import {
  getShoppingListCacheIdentity,
  getShoppingListCacheMetadata,
  getShoppingListSnapshot,
  installShoppingListSnapshot,
  subscribeShoppingListCommands,
} from "@/lib/shopping/shoppingListStore";

function applyProjectedCommand(
  snapshot: ShoppingListContents,
  record: ShoppingCommandOutboxRecord,
): ShoppingListContents {
  if (record.command.itemType === "ingredient") {
    const checked = new Set(snapshot.checked);
    if (record.command.checked) checked.add(record.command.itemId);
    else checked.delete(record.command.itemId);
    return { ...snapshot, checked: [...checked] };
  }
  return {
    ...snapshot,
    extras: snapshot.extras.map((extra) =>
      extra.id === record.command.itemId
        ? { ...extra, checked: record.command.checked }
        : extra,
    ),
  };
}

function commandFailureOutcome(
  error: unknown,
): "conflict" | "dead_letter" | "retry" {
  if (!isApiError(error)) return "retry";
  if (error.status === 409) return "conflict";
  return [400, 401, 403, 422].includes(error.status) ? "dead_letter" : "retry";
}

async function recordCommandFailure(
  record: ShoppingCommandOutboxRecord,
  error: unknown,
): Promise<ShoppingCommandOutboxRecord> {
  const outcome = commandFailureOutcome(error);
  const attempts = record.attempts + 1;
  return updateShoppingCommand(record, {
    attempts,
    lastError: error instanceof Error ? error.message : "The command failed",
    nextAttemptAt:
      outcome === "retry"
        ? Date.now() + Math.min(60_000, 1_000 * 2 ** attempts)
        : Number.MAX_SAFE_INTEGER,
    outcome,
  });
}

async function replayShoppingCommandQueue({
  canonical: initialCanonical,
  commands,
  ready,
  userId,
}: {
  canonical: StoredShoppingList;
  commands: ShoppingCommandOutboxRecord[];
  ready: ShoppingCommandOutboxRecord[];
  userId: string;
}): Promise<{
  canonical: StoredShoppingList;
  remaining: ShoppingCommandOutboxRecord[];
  replayBase: string;
}> {
  let canonical = initialCanonical;
  let remaining = commands;
  for (const [index, queued] of ready.entries()) {
    const record =
      index === 0 || queued.baseRevision === canonical.revision
        ? queued
        : await updateShoppingCommand(queued, {
            baseRevision: canonical.revision,
          });
    try {
      const applied = await applyShoppingListCommand({
        commandId: record.commandId,
        listId: record.listId,
        baseRevision: record.baseRevision,
        command: record.command,
      });
      if (BigInt(applied.revision) >= BigInt(canonical.revision)) {
        canonical = applied;
      }
      await removeShoppingCommand(userId, record.commandId);
      remaining = remaining.filter(
        ({ commandId }) => commandId !== record.commandId,
      );
    } catch (error) {
      const updated = await recordCommandFailure(record, error);
      remaining = remaining.map((candidate) =>
        candidate.commandId === updated.commandId ? updated : candidate,
      );
      break;
    }
  }
  return { canonical, remaining, replayBase: initialCanonical.revision };
}

function readyCommands(
  commands: ShoppingCommandOutboxRecord[],
  completed: Set<string>,
  serverList: StoredShoppingList,
  now: number,
) {
  const ids = new Set(commands.map((record) => record.commandId));
  for (const id of completed) if (!ids.has(id)) completed.delete(id);
  const scoped = commands.filter(
    (record) =>
      !completed.has(record.commandId) &&
      record.listId === serverList.id &&
      record.resourceId === serverList.resourceId,
  );
  const ready: ShoppingCommandOutboxRecord[] = [];
  for (const record of scoped) {
    if (
      (record.outcome !== "pending" && record.outcome !== "retry") ||
      record.nextAttemptAt > now
    )
      break;
    ready.push(record);
  }
  return ready;
}

export type LocalReceipt = { listId: string; base: string; revision: string };

async function advanceFirstCommand(
  ready: ShoppingCommandOutboxRecord[],
  current: StoredShoppingList,
  receipt: LocalReceipt | undefined,
) {
  const first = ready[0];
  const revision =
    receipt?.listId === current.id && receipt.base === first?.baseRevision
      ? receipt.revision
      : undefined;
  if (
    first &&
    revision &&
    revision === current.revision &&
    revision !== first.baseRevision
  ) {
    ready[0] = await updateShoppingCommand(first, {
      baseRevision: revision,
    });
  }
}

function installProjection(
  canonical: StoredShoppingList,
  serverList: StoredShoppingList,
  remaining: ShoppingCommandOutboxRecord[],
) {
  const remoteProjection = remaining
    .filter(
      (record) =>
        record.listId === canonical.id &&
        record.resourceId === canonical.resourceId,
    )
    .reduce(
      (snapshot, record) => applyProjectedCommand(snapshot, record),
      canonical.snapshot,
    );
  const local = getShoppingListSnapshot();
  const baseline =
    getShoppingListCacheMetadata().confirmedSnapshot ?? serverList.snapshot;
  const projected = mergeLocalShoppingListChanges(
    baseline,
    local,
    remoteProjection,
  );
  installShoppingListSnapshot(
    projected,
    canonical.id,
    "install",
    true,
    canonical.revision,
    {
      confirmedSnapshot: canonical.snapshot,
      hasUnsavedChanges:
        JSON.stringify(projected) !== JSON.stringify(canonical.snapshot),
    },
    canonical.resourceId,
  );
}

function rememberCompleted(
  batch: Set<string>,
  remaining: ShoppingCommandOutboxRecord[],
  completed: Set<string>,
) {
  const pendingIds = new Set(remaining.map((record) => record.commandId));
  for (const id of batch) if (!pendingIds.has(id)) completed.add(id);
}

export function useShoppingCommandSync(
  userId: string,
  serverList: StoredShoppingList | undefined,
  installedId: string | undefined,
  initialCommands: readonly ShoppingCommandOutboxRecord[],
  pendingSaves: ReadonlyMap<string, Promise<void>>,
  acknowledged: { current: LocalReceipt | undefined },
) {
  const queryClient = useQueryClient();
  const [commands, setCommands] = useState<ShoppingCommandOutboxRecord[]>([
    ...initialCommands,
  ]);
  const [replayTick, setReplayTick] = useState(0);
  const [storageError, setStorageError] = useState(false);
  const replaying = useRef(false);
  const duringReplay = useRef<ShoppingCommandOutboxRecord[]>([]);
  const completed = useRef(new Set<string>());
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const isCurrent = useCallback((list: StoredShoppingList) => {
    const identity = getShoppingListCacheIdentity();
    return (
      active.current &&
      identity.listId === list.id &&
      identity.resourceId === list.resourceId
    );
  }, []);

  useEffect(() => setCommands([...initialCommands]), [initialCommands]);

  useEffect(() => {
    if (!serverList || installedId !== serverList.id) return;
    return subscribeShoppingListCommands((intent) => {
      const { revision } = getShoppingListCacheIdentity();
      if (!revision) return;
      void enqueueShoppingCommand({
        ...intent,
        actorUserId: userId,
        resourceId: serverList.resourceId,
        householdId:
          serverList.scope.type === "household"
            ? serverList.scope.household.id
            : null,
        listId: serverList.id,
        baseRevision: revision,
      })
        .then((record) => {
          if (replaying.current) duringReplay.current.push(record);
          setCommands((current) => [...current, record]);
        })
        .catch(() => {
          if (!isCurrent(serverList)) return;
          installShoppingListSnapshot(
            getShoppingListSnapshot(),
            serverList.id,
            "local",
            true,
            revision,
            undefined,
            serverList.resourceId,
          );
        });
    });
  }, [installedId, isCurrent, serverList, userId]);

  useEffect(() => {
    const replay = () => setReplayTick((current) => current + 1);
    globalThis.addEventListener("online", replay);
    return () => globalThis.removeEventListener("online", replay);
  }, []);

  useEffect(() => {
    const retryAt = Math.min(
      ...commands
        .filter(({ outcome }) => outcome === "retry")
        .map(({ nextAttemptAt }) => nextAttemptAt),
    );
    if (!Number.isFinite(retryAt)) return;
    const timer = setTimeout(
      () => setReplayTick((current) => current + 1),
      Math.max(0, retryAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [commands]);

  useEffect(() => {
    if (
      !serverList ||
      installedId !== serverList.id ||
      replaying.current ||
      globalThis.navigator?.onLine === false
    ) {
      return;
    }
    const latestList = queryClient.getQueryData<StoredShoppingList>(
      recipeQueryKeys.shoppingList(userId),
    );
    if (latestList && latestList.revision !== serverList.revision) return;
    const ready = readyCommands(
      commands,
      completed.current,
      serverList,
      Math.max(Date.now(), replayTick),
    );
    if (ready.length === 0) return;
    replaying.current = true;
    duringReplay.current = [];

    const previousSave = pendingSaves.get(serverList.id);
    const batch = new Set(commands.map((record) => record.commandId));
    void (async () => {
      await previousSave;
      if (!isCurrent(serverList)) return null;
      const current =
        queryClient.getQueryData<StoredShoppingList>(
          recipeQueryKeys.shoppingList(userId),
        ) ?? serverList;
      await advanceFirstCommand(ready, current, acknowledged.current);
      return replayShoppingCommandQueue({
        canonical: current,
        commands: [...commands],
        ready,
        userId,
      });
    })()
      .then((result) => {
        if (!result) return;
        const { canonical, remaining } = result;
        setStorageError(false);
        if (!isCurrent(canonical)) return;
        if (canonical.revision !== result.replayBase) {
          acknowledged.current = {
            listId: canonical.id,
            base: result.replayBase,
            revision: canonical.revision,
          };
        }
        rememberCompleted(batch, remaining, completed.current);
        setCommands((current) => [
          ...remaining,
          ...current.filter((record) => !batch.has(record.commandId)),
        ]);
        const latest = queryClient.getQueryData<StoredShoppingList>(
          recipeQueryKeys.shoppingList(userId),
        );
        if (
          latest &&
          (latest.id !== canonical.id ||
            BigInt(latest.revision) > BigInt(canonical.revision))
        )
          return;
        installProjection(canonical, serverList, [
          ...remaining,
          ...duringReplay.current,
        ]);
        queryClient.setQueryData<StoredShoppingList>(
          recipeQueryKeys.shoppingList(userId),
          canonical,
        );
      })
      .catch(() => {
        if (active.current) setStorageError(true);
      })
      .finally(() => {
        replaying.current = false;
      });
  }, [
    acknowledged,
    commands,
    installedId,
    pendingSaves,
    isCurrent,
    queryClient,
    replayTick,
    serverList,
    userId,
  ]);

  const scopedCommands = commands.filter(
    (record) =>
      record.listId === serverList?.id &&
      record.resourceId === serverList.resourceId,
  );
  const failed = scopedCommands.filter(
    ({ outcome }) => outcome === "conflict" || outcome === "dead_letter",
  );
  const pending = scopedCommands.filter(
    ({ outcome }) => outcome === "pending" || outcome === "retry",
  );
  const useServerVersion = () => {
    const rejected = failed[0];
    if (!serverList || !rejected || !isCurrent(serverList)) return;
    void removeShoppingCommand(userId, rejected.commandId)
      .then(() => {
        if (!isCurrent(serverList)) return;
        // Resolve only the item the user reviewed. Other queued checks and
        // unrelated local additions must survive conflict resolution.
        const local = getShoppingListSnapshot();
        const { itemId, itemType } = rejected.command;
        const checked =
          itemType === "ingredient"
            ? serverList.snapshot.checked.includes(itemId)
            : serverList.snapshot.extras.some(
                (extra) => extra.id === itemId && extra.checked,
              );
        const restored = applyProjectedCommand(local, {
          ...rejected,
          command: { ...rejected.command, checked },
        });
        const remaining = scopedCommands.filter(
          (record) => record.commandId !== rejected.commandId,
        );
        const next = remaining.reduce(
          (snapshot, record) => applyProjectedCommand(snapshot, record),
          restored,
        );
        installShoppingListSnapshot(
          next,
          serverList.id,
          "install",
          true,
          serverList.revision,
          {
            confirmedSnapshot: serverList.snapshot,
            hasUnsavedChanges:
              JSON.stringify(next) !== JSON.stringify(serverList.snapshot),
          },
          serverList.resourceId,
        );
        setCommands((current) =>
          current.filter((record) => record.commandId !== rejected.commandId),
        );
        void queryClient.invalidateQueries({
          queryKey: recipeQueryKeys.shoppingList(userId),
        });
      })
      .catch(() => setStorageError(true));
  };
  const retry = () => {
    setStorageError(false);
    setReplayTick((current) => current + 1);
  };
  return { failed, pending, useServerVersion, storageError, retry };
}
