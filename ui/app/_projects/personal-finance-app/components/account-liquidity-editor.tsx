"use client";

import { useId, useState } from "react";
import {
  type AccountDetailView,
  accountLiquidity,
  formatAssetTrackerError,
  type LiquidityTier,
  type TaxWrapper,
  TaxWrapperSchema,
} from "@/app/_projects/personal-finance-app/domain";
import { LIQUIDITY_TIER_LABELS } from "@/app/_projects/personal-finance-app/lib";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const editorFields = selectAssetTrackerFields(
  "setAccountWrapper",
  "setAccountLiquidity",
  "balanceReviewKey",
);

const OPTIONS = Object.entries(LIQUIDITY_TIER_LABELS) as [
  LiquidityTier,
  string,
][];

const wrapperLabels: Record<TaxWrapper, string> = {
  isa: "ISA (cash or stocks and shares)",
  taxable: "Taxable account",
  pension: "Pension",
};

export function WrapperField({
  value,
  change,
  disabled,
}: Readonly<{
  value?: TaxWrapper;
  change: (value: TaxWrapper | undefined) => void;
  disabled: boolean;
}>) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        Tax wrapper
      </label>
      <Select
        disabled={disabled}
        value={value ?? "unknown"}
        onValueChange={(v) =>
          change(v === "unknown" ? undefined : TaxWrapperSchema.parse(v))
        }
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="unknown">Unclassified</SelectItem>
          {TaxWrapperSchema.options.map((v) => (
            <SelectItem key={v} value={v}>
              {wrapperLabels[v]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function AccountLiquidityEditor({
  account,
}: Readonly<{ account: AccountDetailView }>) {
  const { setAccountLiquidity, setAccountWrapper, balanceReviewKey } =
    useAssetTracker(editorFields);
  const reviewedAccountKey = balanceReviewKey(account.id);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(change: () => Promise<void>) {
    setSaving(true);
    try {
      await change();
      setError(null);
    } catch (err) {
      setError(formatAssetTrackerError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      {account.assetType !== "property" && reviewedAccountKey && (
        <WrapperField
          value={account.taxWrapper}
          disabled={saving}
          change={(value) =>
            save(() =>
              setAccountWrapper({
                reviewedAccountKey,
                accountId: account.id,
                taxWrapper: value ?? null,
              }),
            )
          }
        />
      )}
      <AccessField
        account={account}
        saving={saving}
        change={(value) =>
          save(() =>
            setAccountLiquidity({
              accountId: account.id,
              liquidity: value as LiquidityTier,
            }),
          )
        }
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function AccessField({
  account,
  saving,
  change,
}: Readonly<{
  account: AccountDetailView;
  saving: boolean;
  change: (value: string) => void;
}>) {
  return (
    <>
      <div>
        <h3 className="text-sm font-medium">Access to funds</h3>
        <p className="text-xs text-muted-foreground">
          Controls whether this balance counts towards cash or liquid runway.
        </p>
      </div>
      <Select
        value={accountLiquidity(account)}
        onValueChange={change}
        disabled={saving}
      >
        <SelectTrigger
          aria-label={`Access to funds for ${account.name}`}
          className="w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {OPTIONS.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
