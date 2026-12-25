import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@hq/ui/select";
import { useState } from "react";
import type {
  MortgageCalculatorAssumptions,
  MortgageRepaymentType,
} from "@/personal-finance-app/domain";
import { repaymentTypeLabel } from "@/personal-finance-app/domain";

type NumberField = {
  field: {
    [K in keyof MortgageCalculatorAssumptions]-?: MortgageCalculatorAssumptions[K] extends number
      ? K
      : never;
  }[keyof MortgageCalculatorAssumptions];
  label: string;
  percent?: boolean;
  step?: string;
};

function normalizeNumber(definition: NumberField, rawValue: string) {
  if (rawValue === "") return null;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return null;
  const value = parsed / (definition.percent ? 100 : 1);
  if (definition.field === "purchasePrice") return Math.max(value, 1);
  if (definition.field === "termMonths") {
    return Math.min(Math.max(Math.round(value), 1), 1_200);
  }
  if (definition.percent) return Math.min(Math.max(value, 0), 1);
  return Math.max(value, 0);
}

const SECTIONS: ReadonlyArray<{ title: string; fields: NumberField[] }> = [
  {
    title: "Property and funds",
    fields: [
      { field: "purchasePrice", label: "Property price", step: "1000" },
      { field: "availableFunds", label: "Funds available", step: "1000" },
      { field: "depositAmount", label: "Deposit or equity", step: "1000" },
    ],
  },
  {
    title: "Mortgage product",
    fields: [
      { field: "initialAnnualRate", label: "Initial rate", percent: true },
      { field: "termMonths", label: "Term, months", step: "12" },
      {
        field: "followOnAnnualRate",
        label: "Rate after first change (e.g. SVR)",
        percent: true,
      },
      { field: "refinanceFee", label: "Refinance fee", step: "100" },
    ],
  },
  {
    title: "Costs and overpayments",
    fields: [
      { field: "purchaseFees", label: "Purchase fees", step: "100" },
      { field: "taxes", label: "Purchase taxes", step: "100" },
      { field: "transactionCosts", label: "Transaction costs", step: "100" },
      { field: "monthlyOverpayment", label: "Monthly overpayment", step: "50" },
      {
        field: "overpaymentAllowance",
        label: "Annual overpayment allowance",
        step: "500",
      },
      {
        field: "overpaymentChargeRate",
        label: "Charge above allowance",
        percent: true,
      },
    ],
  },
];

function NumberInput({
  definition,
  value,
  onChange,
}: Readonly<{
  definition: NumberField;
  value: number;
  onChange: (value: number) => void;
}>) {
  const id = `mortgage-calculator-${definition.field}`;
  return (
    <label htmlFor={id} className="space-y-1 text-xs text-muted-foreground">
      <span>{definition.label}</span>
      <Input
        id={id}
        aria-label={definition.label}
        type="number"
        inputMode="decimal"
        min="0"
        step={definition.step ?? "0.1"}
        value={definition.percent ? value * 100 : value}
        onChange={(event) => {
          const next = normalizeNumber(definition, event.target.value);
          if (next != null) onChange(next);
        }}
      />
    </label>
  );
}

type ControlProps = Readonly<{
  assumptions: MortgageCalculatorAssumptions;
  onChange(next: MortgageCalculatorAssumptions): void;
}>;

function useRateDraft({ assumptions, onChange }: ControlProps) {
  const [date, setDate] = useState("");
  const [rateText, setRateText] = useState("");
  const current = assumptions.additionalRateChanges ?? [];
  const rate = Number(rateText) / 100;
  const valid =
    date.length === 10 &&
    rateText.trim() !== "" &&
    Number.isFinite(rate) &&
    rate >= 0 &&
    rate <= 1 &&
    date > assumptions.firstPaymentDate &&
    date !== assumptions.fixedPeriodEnd;
  const exists = current.some((entry) => entry.date === date);

  function apply() {
    const updated = [
      ...current.filter((entry) => entry.date !== date),
      { date, rate },
    ].sort((a, b) => a.date.localeCompare(b.date));
    onChange({ ...assumptions, additionalRateChanges: updated });
    setDate("");
    setRateText("");
  }
  return {
    date,
    setDate,
    rateText,
    setRateText,
    valid: valid && (exists || current.length < 1200),
    exists,
    apply,
  };
}

function RateEditor(props: ControlProps) {
  const { date, setDate, rateText, setRateText, valid, exists, apply } =
    useRateDraft(props);
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2">
      <label
        htmlFor="mortgage-additional-rate-date"
        className="space-y-1 text-xs"
      >
        <span className="block">Effective date</span>
        <Input
          id="mortgage-additional-rate-date"
          aria-label="Additional rate effective date"
          type="date"
          min={props.assumptions.firstPaymentDate}
          value={date}
          onChange={(event) => setDate(event.target.value)}
        />
      </label>
      <label htmlFor="mortgage-additional-rate" className="space-y-1 text-xs">
        <span className="block">Annual rate (%)</span>
        <Input
          id="mortgage-additional-rate"
          aria-label="Additional annual rate"
          type="number"
          className="w-28"
          min="0"
          max="100"
          step="0.01"
          value={rateText}
          onChange={(event) => setRateText(event.target.value)}
        />
      </label>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!valid}
        onClick={apply}
      >
        {exists ? "Update rate" : "Add rate change"}
      </Button>
    </div>
  );
}

function AdditionalMortgageRates({ assumptions, onChange }: ControlProps) {
  const current = assumptions.additionalRateChanges ?? [];

  return (
    <details
      className="rounded-md border p-3"
      open={current.length > 0 || undefined}
    >
      <summary className="cursor-pointer text-sm font-medium">
        Additional rate changes
      </summary>
      <p className="mt-2 text-xs text-muted-foreground">
        Enter a rate for each known change, including a new fixed rate or the
        lender’s standard variable rate (SVR).
      </p>
      {current.length > 0 && (
        <ul className="mt-2 divide-y text-sm">
          {current.map(({ date, rate }, index) => (
            <li
              key={`${date}-${index}`}
              className="flex flex-wrap items-center gap-x-3 py-1"
            >
              <time dateTime={date}>{date}</time>
              <span className="tabular-nums">{(rate * 100).toFixed(2)}%</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Remove rate change on ${date}`}
                onClick={() => {
                  const remaining = current.filter(
                    (_, position) => index !== position,
                  );
                  onChange({
                    ...assumptions,
                    additionalRateChanges: remaining.length
                      ? remaining
                      : undefined,
                  });
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}

      <RateEditor assumptions={assumptions} onChange={onChange} />
    </details>
  );
}

function MortgageDateInput({
  assumptions,
  onChange,
  field,
  label,
}: ControlProps &
  Readonly<{
    field: "accrualStartDate" | "firstPaymentDate" | "fixedPeriodEnd";
    label: string;
  }>) {
  const [rejectedDate, setRejectedDate] = useState("");
  const conflicts = (date: string) =>
    field === "fixedPeriodEnd" &&
    assumptions.additionalRateChanges?.some((entry) => entry.date === date);

  function setDate(value: string) {
    if (field === "firstPaymentDate" && value === "") return;
    if (conflicts(value)) {
      setRejectedDate(value);
      return;
    }
    setRejectedDate("");
    onChange({ ...assumptions, [field]: value || undefined });
  }

  const id = `mortgage-calculator-${field}`;
  return (
    <label htmlFor={id} className="space-y-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <Input
        id={id}
        aria-label={label}
        type="date"
        value={assumptions[field] ?? ""}
        onChange={(event) => setDate(event.target.value)}
      />
      {conflicts(rejectedDate) && (
        <span role="alert" className="block text-destructive">
          An additional rate already applies on {rejectedDate}. Choose another
          date or remove that rate first.
        </span>
      )}
    </label>
  );
}

function MortgageDates({ assumptions, onChange }: ControlProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="space-y-1 text-xs text-muted-foreground">
        <span>Repayment type</span>
        <Select
          value={assumptions.repaymentType}
          onValueChange={(value: MortgageRepaymentType) =>
            onChange({ ...assumptions, repaymentType: value })
          }
        >
          <SelectTrigger aria-label="Repayment type" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(["repayment", "interest-only"] as const).map((value) => (
              <SelectItem key={value} value={value}>
                {repaymentTypeLabel(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {(
        [
          ["accrualStartDate", "Interest starts"],
          ["firstPaymentDate", "First payment"],
          ["fixedPeriodEnd", "First rate change (e.g. fix ends)"],
        ] as const
      ).map(([field, label]) => (
        <MortgageDateInput
          key={field}
          field={field}
          label={label}
          assumptions={assumptions}
          onChange={onChange}
        />
      ))}
    </div>
  );
}

export function MortgageCalculatorControls({
  assumptions,
  onChange,
}: Readonly<{
  assumptions: MortgageCalculatorAssumptions;
  onChange: (next: MortgageCalculatorAssumptions) => void;
}>) {
  const setNumber = (
    field: keyof MortgageCalculatorAssumptions,
    value: number,
  ) => onChange({ ...assumptions, [field]: value });

  return (
    <details className="rounded-md border p-4">
      <summary className="cursor-pointer text-sm font-medium">
        Adjust mortgage assumptions
      </summary>
      <div className="mt-4 space-y-5">
        <MortgageDates assumptions={assumptions} onChange={onChange} />
        {SECTIONS.map((section) => (
          <section key={section.title}>
            <h3 className="mb-3 text-xs font-medium text-muted-foreground">
              {section.title}
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {section.fields.map((definition) => (
                <NumberInput
                  key={definition.field}
                  definition={definition}
                  value={assumptions[definition.field]}
                  onChange={(value) => setNumber(definition.field, value)}
                />
              ))}
            </div>
          </section>
        ))}
        <AdditionalMortgageRates
          assumptions={assumptions}
          onChange={onChange}
        />
        <p className="text-xs text-muted-foreground">
          Rates are planning assumptions, not lender offers. Enter quoted fees
          and taxes for the transaction you are considering.
        </p>
      </div>
    </details>
  );
}
