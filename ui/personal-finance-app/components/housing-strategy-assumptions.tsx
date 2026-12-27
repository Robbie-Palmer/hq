import { Input } from "@hq/ui/input";
import type {
  HousingPlanningPosition,
  HousingStrategyAssumptions,
  HousingStrategyKind,
} from "@/personal-finance-app/domain";

export const HOUSING_STRATEGIES: HousingStrategyKind[] = [
  "stay",
  "sell-and-rent",
  "downsize",
  "equity-release",
];

export const HOUSING_STRATEGY_LABELS: Record<HousingStrategyKind, string> = {
  stay: "Stay",
  "sell-and-rent": "Sell and rent",
  downsize: "Downsize",
  "equity-release": "Equity release",
};

export type HousingMoneyField = Exclude<
  keyof HousingStrategyAssumptions,
  "kind" | "moveDate"
>;

export type HousingAssumptionEdits = Partial<
  Record<HousingStrategyKind, Partial<Record<HousingMoneyField, number>>>
>;

export function missingHousingInput(
  assumptions: HousingStrategyAssumptions,
  edits: HousingAssumptionEdits[HousingStrategyKind],
): string | null {
  switch (assumptions.kind) {
    case "sell-and-rent":
      return assumptions.annualRent > 0 ? null : "Enter annual rent";
    case "downsize":
      if (assumptions.replacementHousingCost <= 0)
        return "Enter a replacement home price";
      return edits?.annualOwnershipCost != null
        ? null
        : "Enter the annual ownership cost";
    case "equity-release":
      if (assumptions.equityReleaseAdvance <= 0) return "Enter a gross advance";
      if (edits?.equityReleaseAnnualRate == null)
        return "Enter the new mortgage rate";
      return edits?.annualBorrowingCost != null
        ? null
        : "Enter the annual mortgage payment";
    case "stay":
      return null;
  }
}

type FieldDefinition = {
  field: HousingMoneyField;
  label: string;
  percent?: boolean;
};

const COMMON_FIELDS: FieldDefinition[] = [
  { field: "transactionCosts", label: "Transaction costs" },
  { field: "taxesAndFees", label: "Taxes or product fees" },
];

const STRATEGY_FIELDS: Record<HousingStrategyKind, FieldDefinition[]> = {
  stay: [{ field: "annualOwnershipCost", label: "Annual ownership cost" }],
  "sell-and-rent": [
    { field: "salePrice", label: "Sale price" },
    { field: "mortgageSettlement", label: "Mortgage settlement" },
    ...COMMON_FIELDS,
    { field: "annualRent", label: "Annual rent" },
  ],
  downsize: [
    { field: "salePrice", label: "Sale price" },
    { field: "mortgageSettlement", label: "Mortgage settlement" },
    ...COMMON_FIELDS,
    { field: "replacementHousingCost", label: "Replacement home" },
    { field: "annualOwnershipCost", label: "Annual ownership cost" },
    { field: "annualBorrowingCost", label: "Annual borrowing cost" },
  ],
  "equity-release": [
    { field: "equityReleaseAdvance", label: "Gross equity advance" },
    ...COMMON_FIELDS,
    { field: "annualOwnershipCost", label: "Annual ownership cost" },
    {
      field: "equityReleaseAnnualRate",
      label: "New mortgage rate (%)",
      percent: true,
    },
    { field: "annualBorrowingCost", label: "Annual mortgage payment" },
  ],
};

export function createInitialHousingAssumptions(
  kind: HousingStrategyKind,
  position: HousingPlanningPosition,
): HousingStrategyAssumptions {
  const sellsHome = kind === "sell-and-rent" || kind === "downsize";
  return {
    kind,
    moveDate: position.asOfDate,
    salePrice: sellsHome ? position.homeValue : 0,
    mortgageSettlement: sellsHome ? position.mortgageBalance : 0,
    transactionCosts: 0,
    taxesAndFees: 0,
    replacementHousingCost: 0,
    annualRent: 0,
    annualOwnershipCost: 0,
    annualBorrowingCost: 0,
    equityReleaseAdvance: 0,
  };
}

function MoneyInput({
  definition,
  strategy,
  value,
  onChange,
}: Readonly<{
  definition: FieldDefinition;
  strategy: HousingStrategyKind;
  value: number | "";
  onChange: (field: HousingMoneyField, value: number | null) => void;
}>) {
  const { field, label, percent } = definition;
  const id = `${strategy}-${field}`;
  return (
    <label htmlFor={id} className="space-y-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <Input
        id={id}
        aria-label={`${HOUSING_STRATEGY_LABELS[strategy]} ${label}`}
        type="number"
        inputMode="decimal"
        min="0"
        max={percent ? 100 : undefined}
        step={percent ? "0.01" : "100"}
        value={
          percent && value !== "" ? Math.round(value * 10_000) / 100 : value
        }
        onChange={(event) => {
          const { valueAsNumber } = event.currentTarget;
          let nextValue: number | null = null;
          if (Number.isFinite(valueAsNumber)) {
            nextValue = percent
              ? Math.min(100, Math.max(0, valueAsNumber)) / 100
              : Math.max(0, valueAsNumber);
          }
          onChange(field, nextValue);
        }}
      />
    </label>
  );
}

function StrategyAssumptionEditor({
  assumptions,
  edits,
  onChange,
}: Readonly<{
  assumptions: HousingStrategyAssumptions;
  edits: HousingAssumptionEdits[HousingStrategyKind];
  onChange: (field: HousingMoneyField, value: number | null) => void;
}>) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {STRATEGY_FIELDS[assumptions.kind].map((definition) => (
        <MoneyInput
          key={definition.field}
          definition={definition}
          strategy={assumptions.kind}
          value={
            definition.percent ||
            (assumptions.kind === "equity-release" &&
              definition.field === "annualBorrowingCost") ||
            (assumptions.kind === "downsize" &&
              definition.field === "annualOwnershipCost")
              ? (edits?.[definition.field] ?? "")
              : (assumptions[definition.field] ?? "")
          }
          onChange={onChange}
        />
      ))}
    </div>
  );
}

type HousingAssumptionControlProps = Readonly<{
  asOfDate: string;
  assumptions: HousingStrategyAssumptions[];
  edits: HousingAssumptionEdits;
  annualNonHousingExpenditure: number;
  moveDate: string;
  onAnnualSpendingChange: (value: number) => void;
  onMoveDateChange: (value: string | null) => void;
  onScenarioChange: (
    kind: HousingStrategyKind,
    field: HousingMoneyField,
    value: number | null,
  ) => void;
}>;

function GeneralHousingAssumptions({
  asOfDate,
  annualNonHousingExpenditure,
  moveDate,
  onAnnualSpendingChange,
  onMoveDateChange,
}: Pick<
  HousingAssumptionControlProps,
  | "asOfDate"
  | "annualNonHousingExpenditure"
  | "moveDate"
  | "onAnnualSpendingChange"
  | "onMoveDateChange"
>) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label
        htmlFor="housing-move-date"
        className="space-y-1 text-xs text-muted-foreground"
      >
        <span>Move or transaction date</span>
        <Input
          id="housing-move-date"
          aria-label="Housing move date"
          type="date"
          min={asOfDate}
          value={moveDate}
          onChange={(event) => onMoveDateChange(event.target.value || null)}
        />
      </label>
      <label
        htmlFor="annual-non-housing-spending"
        className="space-y-1 text-xs text-muted-foreground"
      >
        <span>Annual non-housing spending</span>
        <Input
          id="annual-non-housing-spending"
          aria-label="Annual non-housing spending assumption"
          type="number"
          inputMode="decimal"
          min="0"
          step="100"
          value={annualNonHousingExpenditure}
          onChange={(event) =>
            onAnnualSpendingChange(Number(event.target.value) || 0)
          }
        />
      </label>
    </div>
  );
}

function HousingStrategyEditors({
  assumptions,
  edits,
  onScenarioChange,
}: Pick<
  HousingAssumptionControlProps,
  "assumptions" | "edits" | "onScenarioChange"
>) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {assumptions.map((scenario) => (
        <details className="rounded-md border p-4" key={scenario.kind}>
          <summary className="cursor-pointer text-sm font-medium">
            {HOUSING_STRATEGY_LABELS[scenario.kind]}
          </summary>
          <div className="mt-3">
            <StrategyAssumptionEditor
              assumptions={scenario}
              edits={edits[scenario.kind]}
              onChange={(field, value) =>
                onScenarioChange(scenario.kind, field, value)
              }
            />
          </div>
        </details>
      ))}
    </div>
  );
}

export function HousingAssumptionControls(
  props: HousingAssumptionControlProps,
) {
  return (
    <details className="rounded-md border p-4">
      <summary className="cursor-pointer text-sm font-medium">
        Adjust assumptions
      </summary>
      <div className="mt-4 space-y-4">
        <GeneralHousingAssumptions {...props} />
        <HousingStrategyEditors {...props} />
        <p className="text-xs text-muted-foreground">
          Add transaction costs and taxes to see their effect on net worth. The
          equity-release mortgage replaces your current loan and adds the
          advance. Enter zero annual payment to add interest to the loan
          balance.
        </p>
      </div>
    </details>
  );
}
