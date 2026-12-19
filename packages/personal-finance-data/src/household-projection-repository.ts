import type { HouseholdProjection } from "personal-finance-contracts/household-projection";
import { readPositions } from "./position-repository";
import type { RuntimeDatabase } from "./connection";
import {
  loadHouseholdBalances,
  loadHouseholdCapitalFlowHistory,
  loadHouseholdIncomeHistory,
  loadHouseholdRecurringFlows,
  loadHouseholdSettings,
  loadHouseholdTransfers,
  readHouseholdAccounts,
} from "./finance-repository";
import { loadHouseholdHmrcEmployment } from "./hmrc-repository";
import { readHouseholdPlanning } from "./planning-repository";
import { loadHouseholdSalaryHistory } from "./salary-repository";

export function loadHouseholdProjection(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
) {
  return db.transaction(async (tx) => {
    const accounts = await readHouseholdAccounts(tx, householdId, actorUserId);
    const [
      balances,
      capitalFlows,
      positions,
      hmrc,
      income,
      planning,
      recurringFlows,
      salary,
      settings,
      transfers,
    ] = await Promise.all([
      loadHouseholdBalances(tx, householdId, actorUserId),
      loadHouseholdCapitalFlowHistory(tx, householdId, actorUserId),
      readPositions(tx, householdId),
      loadHouseholdHmrcEmployment(tx, householdId, actorUserId),
      loadHouseholdIncomeHistory(tx, householdId, actorUserId),
      readHouseholdPlanning(tx, householdId, actorUserId),
      loadHouseholdRecurringFlows(tx, householdId, actorUserId),
      loadHouseholdSalaryHistory(tx, householdId, actorUserId),
      loadHouseholdSettings(tx, householdId, actorUserId),
      loadHouseholdTransfers(tx, householdId, actorUserId),
    ]);
    return {
      accounts,
      balances,
      capitalFlows,
      positions: { revision: accounts.revision, positions },
      hmrc,
      income,
      planning,
      recurringFlows,
      revision: accounts.revision,
      salary,
      settings,
      transfers,
    } satisfies HouseholdProjection;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
