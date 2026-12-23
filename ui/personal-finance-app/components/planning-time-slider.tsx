import { useId } from "react";

export function PlanningTimeSlider({
  label,
  value,
  maximum,
  display,
  onChange,
  minimum = 0,
}: Readonly<{
  label: string;
  value: number;
  maximum: number;
  display: string;
  onChange(value: number): void;
  minimum?: number;
}>) {
  const id = useId();
  return (
    <div className="grid gap-2 rounded-md bg-muted/40 px-3 py-2.5">
      <div className="flex items-center justify-between gap-3 text-sm">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} className="font-medium tabular-nums">
          {display}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={minimum}
        max={Math.max(minimum, maximum)}
        step={1}
        value={value}
        aria-valuetext={display}
        disabled={maximum <= minimum}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
        className="h-7 w-full accent-primary focus-visible:outline-2 focus-visible:outline-ring"
      />
    </div>
  );
}
