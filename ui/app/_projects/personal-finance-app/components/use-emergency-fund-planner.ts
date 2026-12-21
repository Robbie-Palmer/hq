import { useEffect, useMemo, useRef, useState } from "react";
import {
  applyEmergencyFundDerivedFacts,
  type EmergencyFundAccountPolicy,
  type EmergencyFundPlanInput,
  EmergencyFundPlanInputSchema,
  type EmergencyFundStressScenario,
  formatAssetTrackerError,
  includeAllEmergencyFundAccounts,
  initialEmergencyFundPlan,
} from "@/app/_projects/personal-finance-app/domain";
import { useAssetTracker } from "./asset-tracker-provider";

function commaSeparatedText(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function useEmergencyFundPlanner() {
  const context = useAssetTracker(
    ({
      accountDetails,
      analyseEmergencyFundDraft,
      emergencyFundFacts,
      emergencyFundPlans,
      baseCurrency,
      household,
      saveEmergencyFundPlan,
    }) => ({
      accountDetails,
      analyseEmergencyFundDraft,
      emergencyFundFacts,
      emergencyFundPlans,
      baseCurrency,
      household,
      saveEmergencyFundPlan,
    }),
  );
  const plans = context.emergencyFundPlans ?? [];
  const activePlan = plans.find(({ status }) => status === "active");
  const fallback = useMemo(
    () =>
      initialEmergencyFundPlan(
        context.emergencyFundFacts,
        context.accountDetails,
      ),
    [context.accountDetails, context.emergencyFundFacts],
  );
  const currentPlan = useMemo(
    () =>
      includeAllEmergencyFundAccounts(
        activePlan ?? fallback,
        context.accountDetails,
      ),
    [activePlan, context.accountDetails, fallback],
  );
  const planKey = activePlan?.id ?? null;
  const loadedPlanKey = useRef(planKey);
  const [draft, setDraft] = useState<EmergencyFundPlanInput>(currentPlan);
  const [coverageText, setCoverageText] = useState(() =>
    currentPlan.coverageMonths.join(", "),
  );
  const [missingDataText, setMissingDataText] = useState(() =>
    currentPlan.missingData.join(", "),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const analyseDraft = context.analyseEmergencyFundDraft;
  const hasValidTarget =
    EmergencyFundPlanInputSchema.shape.coverageMonths.safeParse(
      draft.coverageMonths,
    ).success;

  useEffect(() => {
    if (loadedPlanKey.current === planKey) return;
    loadedPlanKey.current = planKey;
    setDraft(currentPlan);
    setError(null);
    setCoverageText(currentPlan.coverageMonths.join(", "));
    setMissingDataText(currentPlan.missingData.join(", "));
  }, [currentPlan, planKey]);

  useEffect(() => {
    setDraft((current) =>
      includeAllEmergencyFundAccounts(current, context.accountDetails),
    );
  }, [context.accountDetails]);

  const analysis = useMemo(() => {
    if (!hasValidTarget) return null;
    try {
      return analyseDraft?.(draft) ?? null;
    } catch {
      return null;
    }
  }, [analyseDraft, draft, hasValidTarget]);

  function updateDraft(update: Partial<EmergencyFundPlanInput>) {
    setDraft((current) => ({ ...current, ...update }));
  }

  function updateCoverage(value: string) {
    setCoverageText(value);
    updateDraft({ coverageMonths: value.split(",").map(Number) });
  }

  function updateMissingData(value: string) {
    setMissingDataText(value);
    updateDraft({ missingData: commaSeparatedText(value) });
  }

  function updatePolicy(
    accountId: string,
    update: Partial<EmergencyFundAccountPolicy>,
  ) {
    setDraft((current) => ({
      ...current,
      accountPolicies: current.accountPolicies.map((policy) =>
        policy.accountId === accountId ? { ...policy, ...update } : policy,
      ),
    }));
  }

  function updateScenario(
    index: number,
    update: Partial<EmergencyFundStressScenario>,
  ) {
    setDraft((current) => ({
      ...current,
      stressScenarios: current.stressScenarios.map((scenario, itemIndex) =>
        itemIndex === index ? { ...scenario, ...update } : scenario,
      ),
    }));
  }

  async function save() {
    setSaving(true);
    try {
      if (context.saveEmergencyFundPlan == null) {
        throw new TypeError("Emergency-fund persistence is unavailable");
      }
      await context.saveEmergencyFundPlan(
        EmergencyFundPlanInputSchema.parse(
          applyEmergencyFundDerivedFacts(draft, context.emergencyFundFacts),
        ),
      );
      setError(null);
    } catch (cause) {
      setError(formatAssetTrackerError(cause));
    } finally {
      setSaving(false);
    }
  }

  return {
    ...context,
    activePlan,
    analysis,
    coverageText,
    hasValidTarget,
    draft,
    error,
    missingDataText,
    save,
    saving,
    updateCoverage,
    updateDraft,
    updateMissingData,
    updatePolicy,
    updateScenario,
  };
}
