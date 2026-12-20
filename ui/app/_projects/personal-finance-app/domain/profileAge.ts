import { differenceInCalendarMonths, parseISO } from "date-fns";
import { z } from "zod";
import type { Household } from "./household";

export const BirthMonthSchema = z
  .string()
  .regex(/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/);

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
