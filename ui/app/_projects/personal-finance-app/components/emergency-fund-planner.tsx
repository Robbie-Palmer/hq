"use client";

import { EmergencyFundFacts } from "./emergency-fund-facts";
import {
  MissingDataWarning,
  PlannerHeader,
  ReservePreferences,
  ReserveTarget,
  SaveControls,
  StressAssumptions,
} from "./emergency-fund-planner-controls";
import { EmergencyFundResults } from "./emergency-fund-results";
import { EmergencyFundSources } from "./emergency-fund-sources";
import { useEmergencyFundPlanner } from "./use-emergency-fund-planner";

export function EmergencyFundPlanner() {
  const planner = useEmergencyFundPlanner();
  if (planner.household?.activeScope.kind === "member") {
    return (
      <section className="rounded-lg border p-4 sm:p-6">
        <h3 className="font-semibold">Emergency reserve plan</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Switch the account scope to Household to review and save the shared
          emergency reserve plan.
        </p>
      </section>
    );
  }
  return (
    <section
      aria-label="Emergency reserve plan"
      className="space-y-5 rounded-lg border p-4 sm:p-6"
    >
      <PlannerHeader activePlan={planner.activePlan} />
      <ReserveTarget
        value={planner.coverageText}
        multiple={(planner.activePlan?.coverageMonths.length ?? 0) > 1}
        valid={planner.hasValidTarget}
        onChange={planner.updateCoverage}
      />
      <MissingDataWarning items={planner.draft.missingData} />
      {planner.analysis && (
        <EmergencyFundResults
          analysis={planner.analysis}
          hasSpendingEstimate={
            planner.emergencyFundFacts.essentialMonthlyExpenditure != null
          }
          baseCurrency={planner.baseCurrency}
        />
      )}
      <ReserveAssumptions planner={planner} />
      <SaveControls
        saving={planner.saving}
        hasValidTarget={planner.hasValidTarget}
        hasActivePlan={planner.activePlan != null}
        error={planner.error}
        onSave={planner.save}
      />
    </section>
  );
}

function ReserveAssumptions({
  planner,
}: Readonly<{ planner: ReturnType<typeof useEmergencyFundPlanner> }>) {
  return (
    <details className="rounded-md border p-4">
      <summary className="cursor-pointer font-medium">
        Reserve assumptions and accounts
      </summary>
      <div className="mt-4 space-y-5">
        <EmergencyFundFacts
          baseCurrency={planner.baseCurrency}
          facts={planner.emergencyFundFacts}
        />
        <ReservePreferences
          draft={planner.draft}
          missingDataText={planner.missingDataText}
          onDraftChange={planner.updateDraft}
          onMissingDataChange={planner.updateMissingData}
        />
        <EmergencyFundSources
          accounts={planner.accountDetails}
          analysis={planner.analysis}
          baseCurrency={planner.baseCurrency}
          policies={planner.draft.accountPolicies}
          onPolicyChange={planner.updatePolicy}
        />
        <StressAssumptions
          scenarios={planner.draft.stressScenarios}
          onChange={planner.updateScenario}
        />
      </div>
    </details>
  );
}
