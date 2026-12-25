import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  accountOwnership,
  accountPlan,
  calculationInput,
  calculationResultValue,
  calculationRun,
  commandReceipt,
  factSource,
  financialAccount,
  financialRecord,
  household,
  householdMembership,
  planRecord,
} from "../src";

const durableTables = [
  household,
  householdMembership,
  financialAccount,
  accountOwnership,
  factSource,
  financialRecord,
  planRecord,
  accountPlan,
  calculationRun,
  calculationInput,
  calculationResultValue,
  commandReceipt,
] as const;

describe("Personal Finance relational schema", () => {
  it("defines the durable tenant, temporal, planning, and lineage boundaries", () => {
    expect(durableTables.map(getTableName)).toEqual([
      "household",
      "household_membership",
      "financial_account",
      "account_ownership",
      "fact_source",
      "financial_record",
      "plan_record",
      "account_plan",
      "calculation_run",
      "calculation_input",
      "calculation_result_value",
      "finance_command_receipt",
    ]);
  });

  it("does not hide finance state in JSON columns", () => {
    const sqlTypes = durableTables.flatMap((table) =>
      Object.values(getTableColumns(table)).map((column) => column.getSQLType()),
    );
    expect(sqlTypes).not.toContain("json");
    expect(sqlTypes).not.toContain("jsonb");
  });
});
