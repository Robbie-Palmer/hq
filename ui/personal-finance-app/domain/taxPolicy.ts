export function taxableSalary(pay?: {
  annualGrossSalary?: number | null;
  annualRecordedGrossPay?: number | null;
  annualEmployeePension?: number | null;
  pensionMethod?: string | null;
}) {
  const gross = pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay;
  if (gross == null) return undefined;
  const pension =
    pay?.pensionMethod === "salarySacrifice" || pay?.pensionMethod === "netPay"
      ? (pay.annualEmployeePension ?? 0)
      : 0;
  return Math.max(0, gross - pension);
}
