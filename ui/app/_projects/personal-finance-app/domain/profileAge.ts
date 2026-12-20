import { differenceInCalendarMonths, parseISO } from "date-fns";
import { z } from "zod";
import type { Household, Ownership } from "./household";

export const BirthMonthSchema = z
  .string()
  .regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);

export function validBirthMonth(value: string | null, today: string) {
  if (value === null) return true;
  if (!BirthMonthSchema.safeParse(value).success) return false;
  const months = differenceInCalendarMonths(parseISO(today), parseISO(value));
  return months >= 0 && months <= 120 * 12;
}

export function ageInMonth(birthMonth: string | undefined, date: string) {
  if (!birthMonth) return;
  const age = Math.floor(
    differenceInCalendarMonths(parseISO(date), parseISO(`${birthMonth}-01`)) /
      12,
  );
  return age >= 0 && age <= 130 ? age : undefined;
}

export function agesAtFi(household: Household | undefined, date: string) {
  if (!household) return "";
  const { members, activeScope } = household;
  const multiple = activeScope.kind === "household" && members.length > 1;
  return members
    .flatMap((m) => {
      if (activeScope.kind === "member" && activeScope.memberId !== m.id)
        return [];
      const age = ageInMonth(m.birthMonth, date);
      return age === undefined
        ? []
        : [multiple ? `${m.displayName} age ${age}` : `age ${age}`];
    })
    .join(" · ");
}

// Only a month is recorded, so forecasts use the start of the owner's 60th birthday month.
export function lifetimeIsaAccessDate(
  household: Household,
  ownership?: Ownership,
) {
  if (ownership?.kind !== "personal") return;
  const birth = household.members.find(
    (m) => m.id === ownership.memberId,
  )?.birthMonth;
  if (!birth) return;
  return `${Number(birth.slice(0, 4)) + 60}-${birth.slice(5)}-01`;
}
