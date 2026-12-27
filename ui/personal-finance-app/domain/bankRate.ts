import type { RateChange } from "finance-portfolio";

// https://www.bankofengland.co.uk/boeapps/database/Bank-Rate.asp
export const bankRateChecked = "2026-12-16";
export const bankRates: RateChange[] = [
  { date: "2009-03-05", percent: 0.5 },
  { date: "2016-08-04", percent: 0.25 },
  { date: "2017-11-02", percent: 0.5 },
  { date: "2018-08-02", percent: 0.75 },
  { date: "2020-03-11", percent: 0.25 },
  { date: "2020-03-19", percent: 0.1 },
  { date: "2021-12-16", percent: 0.25 },
  { date: "2022-02-03", percent: 0.5 },
  { date: "2022-03-17", percent: 0.75 },
  { date: "2022-05-05", percent: 1 },
  { date: "2022-06-16", percent: 1.25 },
  { date: "2022-08-04", percent: 1.75 },
  { date: "2022-09-22", percent: 2.25 },
  { date: "2022-11-03", percent: 3 },
  { date: "2022-12-15", percent: 3.5 },
  { date: "2023-02-02", percent: 4 },
  { date: "2023-03-23", percent: 4.25 },
  { date: "2023-05-11", percent: 4.5 },
  { date: "2023-06-22", percent: 5 },
  { date: "2023-08-03", percent: 5.25 },
  { date: "2024-08-01", percent: 5 },
  { date: "2024-11-07", percent: 4.75 },
  { date: "2025-02-06", percent: 4.5 },
  { date: "2025-05-08", percent: 4.25 },
  { date: "2025-08-07", percent: 4 },
  { date: "2025-12-18", percent: 3.75 },
  { date: "2026-11-05", percent: 4 },
];
