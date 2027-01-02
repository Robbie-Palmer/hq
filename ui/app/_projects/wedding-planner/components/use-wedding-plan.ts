"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PlannerApplication } from "../application/application";
import {
  createSampleEditorPlan,
  newEditorPlan,
} from "../application/bootstrap";
import { downloadBackup } from "../application/download";
import {
  decodeWeddingPlanDraft,
  encodeWeddingPlanDraft,
} from "../application/plan-codec";
import { PlanServiceError } from "../application/server-plan";
import type { WeddingPlanDraft } from "../application/types";

export interface WeddingPlanRouteState {
  shared?: boolean;
  state: WeddingPlanDraft | null;
  loading: boolean;
  saving: boolean;
  failedSave?: { message: string; retry?: () => void };
  error: string;
  update(change: (draft: WeddingPlanDraft) => void): void;
  loadSample(): Promise<void>;
  startPlan(hosts: string[]): Promise<void>;
  importPlan(file: File): Promise<void>;
  exportPlan(): void;
  flush(): Promise<void>;
  application: PlannerApplication;
}

export const PlanContext = createContext<WeddingPlanRouteState | null>(null);

function missingSession(): never {
  throw new Error("The wedding planner requires an authenticated session.");
}

function saveFailure(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error("Could not save the plan");
}

export function useWeddingPlan(application?: PlannerApplication) {
  const shared = useContext(PlanContext);
  const standalone = usePlanState(
    application ?? shared?.application ?? missingSession(),
    { enabled: !shared || !!application },
  );
  return application ? standalone : (shared ?? standalone);
}

export function usePlanState(
  application: PlannerApplication,
  {
    enabled = true,
    shared = false,
  }: { enabled?: boolean; shared?: boolean } = {},
): WeddingPlanRouteState {
  const [state, setState] = useState<WeddingPlanDraft | null>(null);
  const replacing = useRef(false);
  const latest = useRef<WeddingPlanDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | Error>(
    "idle",
  );
  const [error, setError] = useState("");
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveError = useRef<Error | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setLoading(true);
    setError("");
    latest.current = null;
    setState(null);
    application
      .load()
      .then((plan) => {
        if (!active) return;
        latest.current = plan;
        setState(plan);
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error ? cause.message : "Could not load the plan",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [application, enabled]);

  useEffect(() => {
    if (saveStatus === "idle") return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveStatus]);

  const actions = useMemo(() => {
    async function save(draft: WeddingPlanDraft) {
      if (latest.current !== draft) return;
      try {
        await application.save(draft);
        saveError.current = null;
      } catch (cause) {
        saveError.current = saveFailure(cause);
      }
      if (latest.current !== draft) return;
      if (saveError.current) setError(saveError.current.message);
      setSaveStatus(saveError.current ?? "idle");
    }

    function update(change: (draft: WeddingPlanDraft) => void): void {
      if (!latest.current || replacing.current) return;
      const draft = structuredClone(latest.current);
      try {
        change(draft);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        return;
      }
      // Update the editable projection immediately. Only send the newest queued
      // snapshot once the preceding write has obtained its next revision.
      latest.current = draft;
      setState(draft);
      enqueue(draft);
    }

    function enqueue(draft: WeddingPlanDraft) {
      setSaveStatus("saving");
      setError("");
      saveQueue.current = saveQueue.current.then(() => save(draft));
    }

    function retrySave() {
      if (replacing.current || !saveError.current || !latest.current) return;
      enqueue(latest.current);
    }

    async function replace(plan: WeddingPlanDraft) {
      if (replacing.current)
        throw new Error("A plan is already being imported.");
      replacing.current = true;
      const pending = saveQueue.current.then(async () => {
        setSaveStatus("saving");
        await application.save(plan);
        saveError.current = null;
        latest.current = plan;
        setState(plan);
        setError("");
      });
      saveQueue.current = pending.catch(() => {});
      try {
        await pending;
      } finally {
        replacing.current = false;
        setSaveStatus(saveError.current ?? "idle");
      }
    }

    async function loadSample(): Promise<void> {
      try {
        await replace(createSampleEditorPlan());
      } catch (cause) {
        setError(saveFailure(cause).message);
      }
    }

    async function importPlan(file: File): Promise<void> {
      await replace(decodeWeddingPlanDraft(await file.text()));
    }

    return {
      update,
      retrySave,
      loadSample,
      startPlan: (hosts: string[]) => replace(newEditorPlan(hosts)),
      importPlan,
      flush: async () => {
        await saveQueue.current;
        if (saveError.current) throw saveError.current;
      },
    };
  }, [application]);

  return useMemo<WeddingPlanRouteState>(() => {
    const { retrySave, ...commands } = actions;
    return {
      ...commands,
      shared,
      state,
      loading,
      saving: saveStatus === "saving",
      failedSave:
        saveStatus instanceof Error
          ? {
              message: saveStatus.message,
              retry:
                saveStatus instanceof PlanServiceError &&
                saveStatus.status < 500
                  ? undefined
                  : retrySave,
            }
          : undefined,
      error,
      exportPlan: () => {
        if (state) downloadBackup(encodeWeddingPlanDraft(state));
      },
      application,
    };
  }, [actions, application, shared, state, loading, saveStatus, error]);
}
