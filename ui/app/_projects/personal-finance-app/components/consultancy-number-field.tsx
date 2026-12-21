"use client";
import { useId } from "react";
import { Input } from "@/components/ui/input";

export function ConsultancyNumberField({
  label,
  value,
  onChange,
  placeholder,
  max,
  min = 0,
  readOnly = false,
}: Readonly<{
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  placeholder?: string;
  max?: number;
  min?: number;
  readOnly?: boolean;
}>) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step="any"
        placeholder={placeholder}
        readOnly={readOnly}
        required={!readOnly}
        className="tabular-nums"
        value={value ?? ""}
        onChange={(event) =>
          onChange(
            event.target.value === "" ? undefined : Number(event.target.value),
          )
        }
      />
    </div>
  );
}
