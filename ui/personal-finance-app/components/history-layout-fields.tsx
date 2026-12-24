import {
  type HistoryLayout,
  layoutColumns,
  suggestLayout,
} from "finance-imports";

export const selection =
  "h-9 min-w-0 w-full rounded-md border border-input bg-background px-2 text-sm";

function LayoutSelect({
  label,
  options,
  selected,
  onSelect,
  empty,
}: Readonly<{
  label: string;
  options: string[];
  selected: number;
  onSelect: (index: number) => void;
  empty?: string;
}>) {
  return (
    <label className="grid min-w-0 gap-1 text-xs">
      {label}
      <select
        aria-label={label}
        className={selection}
        value={selected}
        onChange={(e) => onSelect(Number(e.target.value))}
      >
        {empty && <option value={-1}>{empty}</option>}
        {options.map((option, index) => (
          <option key={option} value={index}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

type LayoutProps = Readonly<{
  layout: HistoryLayout;
  change: (value: HistoryLayout) => void;
}>;

function sheetLabel(sheets: HistoryLayout["sheets"]) {
  if (sheets[0]?.groupedAmounts) return "CSV layout";
  return sheets.some((sheet) => sheet.origin)
    ? "Table or whole sheet"
    : "Worksheet";
}

function SheetRange({ layout, change }: LayoutProps) {
  const { sheets, sheet, across, start, header } = layout;
  const data = sheets[sheet]?.data ?? [];
  const length = across
    ? data.reduce((width, row) => Math.max(width, row.length), 0)
    : data.length;
  const axis = across ? "column" : "row";
  return (
    <>
      {sheets.length > 1 && (
        <LayoutSelect
          label={sheetLabel(sheets)}
          options={sheets.map((s) => s.sheet)}
          selected={sheet}
          onSelect={(i) => change(suggestLayout(sheets, i))}
        />
      )}
      <LayoutSelect
        label="Dates run"
        options={["Down a column", "Across a row"]}
        selected={Number(across)}
        onSelect={(i) => change(suggestLayout(sheets, sheet, Boolean(i)))}
      />
      <label className="grid min-w-0 gap-1 text-xs">
        First {axis} to read
        <input
          key={`${sheet}-${axis}`}
          type="number"
          min={1}
          max={Math.max(1, length)}
          required
          className={selection}
          defaultValue={start + 1}
          onChange={(e) => {
            const first = e.target.validity.valid
              ? e.target.valueAsNumber - 1
              : length;
            change(suggestLayout(sheets, sheet, across, first));
          }}
        />
      </label>
      <label className="col-span-2 flex gap-2 text-sm">
        <input
          type="checkbox"
          checked={header}
          onChange={(e) =>
            change({ ...layout, header: e.target.checked, match: "" })
          }
        />
        First {axis} contains headings
      </label>
    </>
  );
}

export function HistoryLayoutFields({
  layout,
  change,
  multiple,
}: LayoutProps & { readonly multiple?: boolean }) {
  const { date, value, group, match } = layout;
  const { labels, groups } = layoutColumns(layout);
  const set = (patch: Partial<HistoryLayout>) =>
    change({ ...layout, ...patch });
  return (
    <div className="grid min-w-0 grid-cols-2 gap-3">
      <SheetRange layout={layout} change={change} />
      <LayoutSelect
        label="Dates"
        options={labels}
        selected={date}
        onSelect={(i) => set({ date: i })}
      />
      {!multiple && (
        <LayoutSelect
          label="Values"
          options={labels}
          selected={value}
          onSelect={(i) => set({ value: i })}
          empty="Choose a series"
        />
      )}
      <LayoutSelect
        label="Filter by"
        options={labels}
        selected={group}
        onSelect={(i) => set({ group: i, match: "" })}
        empty="All records"
      />
      {group >= 0 && (
        <LayoutSelect
          label="Include only"
          options={groups}
          selected={groups.indexOf(match)}
          onSelect={(i) => set({ match: groups[i] ?? "" })}
          empty="Choose one"
        />
      )}
      <p className="col-span-2 text-xs text-muted-foreground">
        Blank values are skipped. Zeroes are imported. Use day/month/year or
        year-month-day.
      </p>
    </div>
  );
}
