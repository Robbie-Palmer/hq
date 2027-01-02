import { Button } from "@hq/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import { Lock } from "lucide-react";
import {
  lockGuestSeat,
  setTableLock,
  unlockGuestSeat,
} from "../application/table-state";
import type {
  TableAllocation,
  TablePlan,
  WeddingPlanDraft,
} from "../application/types";

type Props = {
  allocation: TableAllocation;
  plan: TablePlan;
  onUpdate(change: (draft: WeddingPlanDraft) => void): void;
};

function TableLocks({ allocation, plan, onUpdate }: Readonly<Props>) {
  return allocation.tables.map((table) => {
    const locked = !!plan.locked_table_guest_ids?.[table.id];
    return (
      <div className="table-guest-row" key={table.id}>
        <strong>{table.name}</strong>
        <Button
          size="sm"
          variant={locked ? "secondary" : "outline"}
          aria-pressed={locked}
          onClick={() =>
            onUpdate((draft) =>
              setTableLock(draft, allocation, table.id, !locked),
            )
          }
        >
          <Lock size={14} /> {locked ? "Unlock table" : "Lock table"}
        </Button>
      </div>
    );
  });
}

function SeatSelect({
  name,
  index,
  capacity,
  onChange,
}: Readonly<{
  name: string;
  index?: number;
  capacity: number;
  onChange(index?: number): void;
}>) {
  return (
    <select
      className="editor-select"
      aria-label={`${name} assigned seat`}
      value={index ?? ""}
      onChange={({ target }) =>
        onChange(target.value === "" ? undefined : Number(target.value))
      }
    >
      <option value="">Any seat</option>
      {Array.from({ length: capacity }, (_, index) => (
        <option key={index} value={index}>
          Seat {index + 1}
        </option>
      ))}
    </select>
  );
}

function GuestLock({
  allocation,
  plan,
  onUpdate,
  guestId,
  name,
  assigned,
}: Readonly<
  Props & {
    guestId: string;
    name: string;
    assigned: string;
  }
>) {
  const lock = plan.locked_assignments?.[guestId];
  const tableId = lock?.table_id ?? assigned;
  const table = allocation.tables.find((item) => item.id === tableId);
  const unlock = () => onUpdate((draft) => unlockGuestSeat(draft, guestId));
  const assign = (id: string, seat?: number) =>
    onUpdate((draft) => lockGuestSeat(draft, guestId, id, seat));
  return (
    <div className="table-guest-row">
      <strong>{name}</strong>
      {table ? (
        <>
          <select
            className="editor-select"
            aria-label={`${name} assigned table`}
            value={tableId}
            onChange={(event) => assign(event.target.value)}
          >
            {allocation.tables.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
          <SeatSelect
            name={name}
            index={lock?.seat_index}
            capacity={table.capacity}
            onChange={(index) => assign(tableId, index)}
          />
        </>
      ) : (
        <span>The locked table is outside this saved plan.</span>
      )}
      {lock && (
        <Button size="sm" variant="ghost" onClick={unlock}>
          Unlock
        </Button>
      )}
    </div>
  );
}

export function SeatingLocks({
  state,
  ...props
}: Readonly<Props & { state: WeddingPlanDraft }>) {
  const names = new Map(state.guests.map((guest) => [guest.id, guest.name]));
  const assignments = new Map(
    props.allocation.tables.flatMap((table) =>
      table.guest_ids.map((id) => [id, table.id] as const),
    ),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Manual assignments &amp; locks</CardTitle>
        <CardDescription>
          Move or lock guests, then recalculate. The optimizer changes only the
          remaining assignments.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <TableLocks {...props} />
        <div className="table-guest-list">
          {[...assignments].map(([id, table]) => (
            <GuestLock
              key={id}
              {...props}
              guestId={id}
              name={names.get(id) ?? id}
              assigned={table}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
