import type { HouseholdProjection } from "personal-finance-contracts/household-projection";
import { readPositions } from "./position-repository";
import type { RuntimeDatabase } from "./connection";
import {
  readHouseholdBalances,
  readHouseholdCapitalFlowHistory,
  readHouseholdIncomeHistory,
  readHouseholdRecurringFlows,
  readHouseholdSettings,
  readHouseholdTransfers,
  readHouseholdAccounts,
} from "./finance-repository";
import { readHouseholdHmrcEmployment } from "./hmrc-repository";
import { readHouseholdPlanning } from "./planning-repository";
import { readHouseholdSalaryHistory } from "./salary-repository";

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
      readHouseholdBalances(tx, householdId, actorUserId),
      readHouseholdCapitalFlowHistory(tx, householdId, actorUserId),
      readPositions(tx, householdId),
      readHouseholdHmrcEmployment(tx, householdId, actorUserId),
      readHouseholdIncomeHistory(tx, householdId, actorUserId),
      readHouseholdPlanning(tx, householdId, actorUserId),
      readHouseholdRecurringFlows(tx, householdId, actorUserId),
      readHouseholdSalaryHistory(tx, householdId, actorUserId),
      readHouseholdSettings(tx, householdId, actorUserId),
      readHouseholdTransfers(tx, householdId, actorUserId),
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
