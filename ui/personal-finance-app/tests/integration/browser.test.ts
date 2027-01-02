import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { UI_ROOT, useExportBrowser } from "@/tests/integration/export-browser";

describe.concurrent("The Long Sum browser rendering", () => {
  const { baseURL: BASE_URL, browser } = useExportBrowser(
    "personal-finance-app/out",
    8795,
  );

  it("keeps the runway tooltip inside the chart when tapped on a phone", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 360, height: 800, hasTouch: true });
      await page.goto(`${BASE_URL}/assettracker/planning#runway`, {
        waitUntil: "domcontentloaded",
      });
      const chart = '[aria-label^="Expected cash, liquid asset"]';
      const tooltip = `${chart} .recharts-tooltip-wrapper`;
      await page.waitForSelector(`${chart} .recharts-line-curve`);
      const bounds = await page.$eval(chart, (el) => {
        el.scrollIntoView({ block: "center", behavior: "instant" });
        return el.getBoundingClientRect().toJSON();
      });
      const dates = new Set<string>();
      for (const x of [
        bounds.left + 55,
        bounds.left + bounds.width / 2,
        bounds.right - 22,
      ]) {
        await page.touchscreen.tap(x, bounds.top + 120);
        await page.waitForSelector(tooltip, { visible: true, timeout: 3000 });
        dates.add(
          await page.$eval(`${tooltip} p`, (el) => el.textContent ?? ""),
        );
        const box = await page.$eval(tooltip, (el) =>
          el.getBoundingClientRect().toJSON(),
        );
        expect(box.left).toBeGreaterThanOrEqual(bounds.left);
        expect(box.right).toBeLessThanOrEqual(bounds.right);
        expect(
          await page.evaluate(() => {
            const root = document.documentElement;
            return root.scrollWidth - root.clientWidth;
          }),
        ).toBeLessThanOrEqual(0);
      }
      expect(dates.size).toBe(3);
    } finally {
      await context.close();
    }
  }, 20_000);

  it("reconciles net worth and adjusts the inflation window on a phone", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.goto(`${BASE_URL}/assettracker`, {
        waitUntil: "domcontentloaded",
      });
      const section = '[aria-label="Net worth changes"]';
      await page.waitForSelector(`${section} .recharts-line-curve`, {
        timeout: 10000,
      });
      const amounts = await page.$$eval(`${section} dd`, (rows) =>
        rows.map((row) =>
          Math.round(Number(row.textContent?.replace(/[^0-9.-]/g, "")) * 100),
        ),
      );
      expect(amounts.length).toBeGreaterThan(8);
      expect(
        amounts.slice(0, -1).reduce((total, amount) => total + amount, 0),
      ).toBe(amounts.at(-1));
      const heading = `${section} h3`;
      expect(await page.$eval(heading, (el) => el.textContent)).toContain(
        "Dec 2024 prices",
      );
      await page.focus('[role="slider"][aria-label="Net worth changes end"]');
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(
        (selector) =>
          document
            .querySelector(selector)
            ?.textContent?.includes("Jun 2024 prices"),
        { timeout: 5000 },
        heading,
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    } finally {
      await context.close();
    }
  }, 30000);

  it("explores demo net worth by account on the exported dashboard", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker`, {
        waitUntil: "domcontentloaded",
      });
      await page.waitForSelector(
        '[aria-label="Market net worth over time"] .recharts-line-curve',
        { timeout: 10000 },
      );
      await page.evaluate(() => {
        Array.from(document.querySelectorAll("button"))
          .find((button) => button.textContent === "Show accounts")
          ?.click();
      });
      await page.waitForSelector(
        '[aria-label="Market net worth by account over time"] .recharts-area-curve',
        { timeout: 10000 },
      );
      const end = '[role="slider"][aria-label="Net worth end"]';
      const prior = await page.$eval(end, (el) =>
        el.getAttribute("aria-valuenow"),
      );
      await page.focus(end);
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(
        (selector, value) =>
          document.querySelector(selector)?.getAttribute("aria-valuenow") !==
          value,
        { timeout: 5000 },
        end,
        prior,
      );
      expect(
        await page.$eval(end, (el) => Number(el.getAttribute("aria-valuenow"))),
      ).toBe(Number(prior) - 1);
    } finally {
      await context.close();
    }
  }, 30000);

  it("scrolls long balance tooltips without changing the selected date", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.evaluateOnNewDocument(() => {
        const accounts = Array.from({ length: 24 }, (_, index) => ({
          id: `savings-${index}`,
          name: `Savings ${index + 1}`,
          provider: "Bank",
          currency: "GBP",
          createdAt: "2025-01-01",
          assetType: "cash",
          taxWrapper: "taxable",
          liquidity: "cash",
          expectedAnnualReturn: 0,
        }));
        const snapshots = accounts.flatMap(({ id }, index) =>
          ["2025-01-01", "2025-02-01", "2025-03-01"].map((date) => ({
            accountId: id,
            date,
            balance: 100 + index,
          })),
        );
        localStorage.setItem(
          "assettracker:data:v1",
          JSON.stringify({ accounts, snapshots }),
        );
      });
      await page.goto(`${BASE_URL}/assettracker/accounts`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator("button::-p-text(Balances and allocation)").click();
      const chart = '[aria-label="Account balances over time"]';
      const plot = await page.waitForSelector(`${chart} [role="application"]`);
      await plot?.evaluate((node) => {
        node.scrollIntoView({ block: "center" });
        if (node instanceof SVGElement) node.focus();
      });
      const tooltip = `${chart} [aria-label^="Account balances on "]`;
      await page.waitForSelector(tooltip, { visible: true });
      const selectedLabel = await page.$eval(tooltip, (node) =>
        node.getAttribute("aria-label"),
      );
      expect(selectedLabel).not.toBeNull();
      const panel = `${chart} [aria-label="${selectedLabel}"]`;
      await page.hover(panel);
      await page.mouse.wheel({ deltaY: 800 });
      await page.waitForFunction(
        (selector) => {
          const node = document.querySelector(selector);
          return (
            node &&
            node.scrollTop > 0 &&
            node.scrollTop + node.clientHeight >= node.scrollHeight - 1
          );
        },
        { timeout: 3000 },
        panel,
      );
      expect(
        await page.$eval(panel, (node) => node.lastElementChild?.textContent),
      ).toContain("£123.00");
      expect(
        await page.$eval(panel, (node) => node.getAttribute("aria-label")),
      ).toBe(selectedLabel);
    } finally {
      await context.close();
    }
  }, 30000);

  it("plots the demo accounts and replays their deposits against UK equities", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/accounts`, {
        waitUntil: "domcontentloaded",
      });
      await page.waitForSelector('[aria-label="Portfolio charts"]');
      await page.locator("button::-p-text(Balances and allocation)").click();
      await page.waitForSelector(
        '[aria-label="Account balances over time"] .recharts-line-curve',
      );
      const start = '[role="slider"][aria-label="Asset allocation start"]';
      await page.waitForSelector(start);
      await page.focus(start);
      await page.keyboard.press("ArrowRight");
      await page.waitForSelector(`${start}[aria-valuenow="1"]`);
      await page.locator("button::-p-text(Full range)").click();
      await page.waitForSelector(`${start}[aria-valuenow="0"]`);
      await page.locator("button::-p-text(Investment returns)").click();
      await page.waitForSelector(
        '[role="img"][aria-label$="cumulative return"] .recharts-line-curve',
        { timeout: 10000 },
      );
      await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll("button"));
        buttons
          .find((button) => button.textContent === "Same deposits")
          ?.click();
      });
      await page.waitForSelector('select:has(option[value="jst1"])');
      await page.select('select:has(option[value="jst1"])', "jst1");
      await page.waitForSelector(
        '[aria-label$="same deposits"] .recharts-line-curve',
        { timeout: 10000 },
      );
      const text = await page.evaluate(() => document.body.innerText);
      expect(text).toContain("vs benchmark");
      expect(text).toContain("Comparison ends");
    } finally {
      await context.close();
    }
  }, 30000);

  it("shows both earners’ balance dates and a single spending period on mobile", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.evaluateOnNewDocument(() => {
        const members = [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ];
        const accounts = members.map(({ id, displayName }) => ({
          id,
          name: displayName,
          assetType: "cash",
          currency: "GBP",
          expectedAnnualReturn: 0,
          createdAt: "2023-01-01",
          provider: "Bank",
        }));
        localStorage.setItem(
          "assettracker:data:v2",
          JSON.stringify({
            format: "assettracker-local-member-income-v1",
            data: {
              household: { members, activeScope: { kind: "household" } },
              accounts,
              ownership: {
                accounts: Object.fromEntries(
                  members.map(({ id }) => [
                    id,
                    { kind: "personal", memberId: id },
                  ]),
                ),
              },
              snapshots: [
                { accountId: "alex", date: "2024-01-31", balance: 1000 },
                { accountId: "sam", date: "2024-01-20", balance: 600 },
                { accountId: "alex", date: "2024-02-29", balance: 1600 },
                { accountId: "sam", date: "2024-02-20", balance: 850 },
              ],
              incomeHistory: [
                { memberId: "alex", date: "2024-02-28", amount: 2500 },
                { memberId: "sam", date: "2024-02-16", amount: 1000 },
              ],
            },
          }),
        );
      });
      await page.goto(
        `${BASE_URL}/assettracker/cash-flow?period=2024-02-29#spending`,
        { waitUntil: "networkidle0" },
      );
      const payments =
        '#period-review[open] [aria-label="Pay used for this estimate"]';
      await page.waitForSelector(payments, { visible: true, timeout: 5000 });
      const text = await page.$eval(payments, (el) => el.textContent);
      expect(text).toContain("Sam · 2024-02-16");
      expect(text).toContain("Balances from 2024-01-20 to 2024-02-20");
      expect(text).toContain("Alex · 2024-02-28");
      const rows = await page.$$eval("table", (tables) => {
        const table = tables.find(
          (table) =>
            table.caption?.textContent === "Income and spending by period",
        );
        return Array.from(
          table?.tBodies[0]?.rows ?? [],
          (row) => row.textContent,
        );
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain("£3,500.00");
      expect(rows[0]).toContain("£2,650.00");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    } finally {
      await context.close();
    }
  }, 30000);

  it("reviews a linked spending period and switches to retained income on mobile", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.goto(
        `${BASE_URL}/assettracker/cash-flow?period=2023-06-01#spending`,
        { waitUntil: "networkidle0" },
      );
      const slider = '#period-review[open] input[type="range"]';
      await page.waitForSelector(slider, { timeout: 5000 });
      expect(
        await page.$eval(slider, (el) => el.getAttribute("aria-valuetext")),
      ).toBe("1 Jun 2023");
      await page.focus(slider);
      await page.keyboard.press("End");
      await page.waitForSelector(`${slider}[aria-valuetext="1 Dec 2024"]`, {
        timeout: 5000,
      });
      await page.waitForSelector("#period-review .recharts-line-curve", {
        timeout: 5000,
      });
      await page.locator("button::-p-text(Retained)").setTimeout(5000).click();
      await page.waitForSelector(
        '[aria-label="Income retained by period"] .recharts-bar-rectangle',
        { timeout: 5000 },
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    } finally {
      await context.close();
    }
  }, 30000);

  it("inspects and saves reserve targets on a narrow screen", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.goto(`${BASE_URL}/assettracker/planning#reserves`, {
        waitUntil: "networkidle0",
      });
      const planner = 'section[aria-label="Emergency reserve plan"]';
      const slider = `${planner} input[type="range"]`;
      const legend = `${planner} [aria-label="Reserve chart legend"]`;
      await page.waitForSelector(`${planner} .recharts-line-curve`, {
        timeout: 5000,
      });
      expect(
        await page.$$eval(`${legend} li`, (items) =>
          items.map((item) => item.textContent),
        ),
      ).toEqual([
        "Current reserve",
        "6-month target",
        "12-month target",
        "18-month target",
      ]);
      await page.focus(slider);
      await page.keyboard.press("End");
      await page.waitForSelector(`${slider}[aria-valuetext="Month 36"]`, {
        timeout: 5000,
      });
      const field = `${planner} input[type="text"]`;
      await page.locator(field).setTimeout(5000).fill("4.5");
      await page
        .locator(`${planner} button::-p-text(Save as new version)`)
        .setTimeout(5000)
        .click();
      await page.waitForSelector(
        `${planner} input[type="number"][value="4.5"]`,
        { timeout: 5000 },
      );
      await page.reload({ waitUntil: "networkidle0" });
      expect(
        await page.$$eval(`${legend} li`, (items) =>
          items.map((item) => item.textContent),
        ),
      ).toEqual(["Current reserve", "4.5-month target"]);
      expect(
        await page.$eval(planner, (el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    } finally {
      await context.close();
    }
  }, 30000);

  it("opens the cash schedule by link and keeps its reserve setting on mobile", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.goto(`${BASE_URL}/assettracker/cash-flow#schedule`, {
        waitUntil: "networkidle0",
      });
      const calendar = 'section[aria-label="Cash calendar"]';
      await page.waitForSelector(`${calendar} .recharts-line-curve`, {
        timeout: 5000,
      });
      const reserve = `${calendar} input[id$="-reserve"]`;
      await page.focus(reserve);
      await page.keyboard.press("Home");
      await page.locator("button::-p-text(Flow map)").setTimeout(5000).click();
      await page.locator("button::-p-text(Schedule)").setTimeout(5000).click();
      expect(await page.$eval(calendar, (el) => el.textContent)).toContain(
        "Reserve · 0 months",
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    } finally {
      await context.close();
    }
  }, 30000);

  it("keeps the Income forecast across tab changes and plots salary equivalents on mobile", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.goto(`${BASE_URL}/assettracker/income`, {
        waitUntil: "networkidle0",
      });
      const forecast = "button::-p-text(Income forecast)";
      const panel = '[role="tabpanel"][data-state="active"]';
      expect(await page.$eval(panel, (el) => el.textContent)).toContain(
        "Manage salary records",
      );
      await page.locator(forecast).setTimeout(5000).click();
      await page.type("::-p-aria(Current days off per year)", "30");
      await page.waitForSelector(`${panel} .recharts-line-curve`, {
        timeout: 5000,
      });
      await page
        .locator("button::-p-text(Income history)")
        .setTimeout(5000)
        .click();
      await page.locator(forecast).setTimeout(5000).click();
      await page.waitForSelector(`${panel} .recharts-reference-dot`, {
        timeout: 5000,
      });
      expect(await page.$eval(panel, (el) => el.textContent)).toContain(
        "230 billable days",
      );
      await page
        .locator("summary::-p-text(Compare rates in a table)")
        .setTimeout(5000)
        .click();
      expect(
        await page.$$eval(
          `${panel} details[open] tbody tr`,
          (rows) => rows.length,
        ),
      ).toBeGreaterThan(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    } finally {
      await context.close();
    }
  }, 30000);

  it("saves a consultancy comparison on the chosen offer across reloads", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/decisions`, {
        waitUntil: "networkidle0",
      });
      const offer = "button::-p-text(Northstar product lead offer)";
      const form = 'form[aria-label="Consultancy comparison"]';
      await page.locator(offer).setTimeout(5000).click();
      await page.type(`${form} input[placeholder="500"]`, "600");
      await page.type("::-p-aria(Paid weeks off in salaried role)", "6");
      await page
        .locator(`${form} button[type="submit"]`)
        .setTimeout(5000)
        .click();
      await page.waitForSelector(`${form} ::-p-text(Comparison saved.)`, {
        timeout: 5000,
      });
      await page.reload({ waitUntil: "networkidle0" });
      await page.locator(offer).setTimeout(5000).click();
      await page.waitForSelector(`${form} button:disabled`, { timeout: 5000 });
      const text = await page.$eval(form, (el) => el.textContent);
      expect(text).toContain("230 billable days");
      expect(text).toContain("£138,000 invoiced");
    } finally {
      await context.close();
    }
  }, 30000);

  it("projects Lifetime ISA access from the selected account owner's birth month", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.evaluateOnNewDocument(() => {
        localStorage.setItem(
          "assettracker:data:v1",
          JSON.stringify({
            format: "assettracker-local-profile-v1",
            data: {
              accounts: [
                {
                  id: "fund",
                  name: "Future savings",
                  provider: "Example",
                  currency: "GBP",
                  createdAt: "2025-01-01",
                  assetType: "cash",
                  taxWrapper: "lifetime-isa",
                  expectedAnnualReturn: 0,
                },
              ],
              snapshots: [
                { accountId: "fund", date: "2025-01-01", balance: 1200 },
              ],
              household: {
                id: "home",
                members: [
                  { id: "alex", displayName: "Alex", birthMonth: "1980-01" },
                  { id: "sam", displayName: "Sam", birthMonth: "1990-07" },
                ],
                activeScope: { kind: "household" },
              },
              ownership: {
                accounts: { fund: { kind: "personal", memberId: "sam" } },
              },
            },
          }),
        );
      });
      await page.goto(`${BASE_URL}/assettracker/planning#monthly-saving`, {
        waitUntil: "networkidle0",
      });
      const text = await page.evaluate(() => document.body.innerText);
      expect(text).toContain("Lifetime ISA · Future savings");
      expect(text).toContain("Estimated access from 2050-07-01");
      expect(text).toContain("Retirement stress ranges");
    } finally {
      await context.close();
    }
  }, 30000);

  it("saves and clears an optional birth month across Settings reloads", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/settings`, {
        waitUntil: "networkidle0",
      });
      const year = '[aria-label="Alex birth year"]';
      const month = '[aria-label="Alex birth month"]';
      const save =
        'form[aria-label="Alex birth details"] button[type="submit"]';
      await page.select(month, "07");
      await page.type(year, "1990");
      await page.click(save);
      await page.waitForSelector(`${save}:disabled`, { timeout: 5000 });
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("assettracker:data:v1") ?? "{}").data
            ?.household.members[0]?.birthMonth === "1990-07",
        { timeout: 5000 },
      );
      await page.reload({ waitUntil: "networkidle0" });
      expect(
        await page.$eval(year, (el) => (el as HTMLInputElement).value),
      ).toBe("1990");
      expect(
        await page.$eval(month, (el) => (el as HTMLSelectElement).value),
      ).toBe("07");
      await page.click(
        'form[aria-label="Alex birth details"] button[type="button"]',
      );
      await page.click(save);
      await page.waitForFunction(
        () => {
          const stored = JSON.parse(
            localStorage.getItem("assettracker:data:v1") ?? "{}",
          );
          return (
            stored.household && !("birthMonth" in stored.household.members[0])
          );
        },
        { timeout: 5000 },
      );
      await page.reload({ waitUntil: "networkidle0" });
      expect(
        await page.$eval(year, (el) => (el as HTMLInputElement).value),
      ).toBe("");
      expect(
        await page.$eval(month, (el) => (el as HTMLSelectElement).value),
      ).toBe("");
    } finally {
      await context.close();
    }
  }, 30000);

  it("saves two account columns together without storing totals", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/imports`, {
        waitUntil: "networkidle0",
      });
      await page.click("button::-p-text(Import spreadsheet)");
      await page.waitForSelector("#spreadsheet-import-kind");
      await page.select("#spreadsheet-import-kind", "matrix");
      await page.select("#spreadsheet-import-owner", "member:sam");
      await page.$eval("#spreadsheet-import-file", (input) => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File(
            ["Date,Marcus Savings,Trading 212 ISA,Total\n2030-01-01,0,125,125"],
            "balances.csv",
            { type: "text/csv" },
          ),
        );
        (input as HTMLInputElement).files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const save = "button::-p-text(Save 2 balances)";
      await page.waitForSelector(save, { timeout: 5000 });
      expect(
        await page.evaluate(() => localStorage.getItem("assettracker:data:v1")),
      ).toBeNull();
      await page.locator(save).setTimeout(5000).click();
      await page.waitForSelector("#spreadsheet-import-file", {
        hidden: true,
        timeout: 5000,
      });
      const rows = await page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("assettracker:data:v1") ?? "{}",
        ).snapshots.filter(
          (row: { date: string }) => row.date === "2030-01-01",
        ),
      );
      expect(rows).toEqual([
        { accountId: "marcus-savings", date: "2030-01-01", balance: 0 },
        { accountId: "trading-212-isa", date: "2030-01-01", balance: 125 },
      ]);
    } finally {
      await context.close();
    }
  }, 30000);

  it("imports only the selected Excel worksheet after confirmation", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/imports`, {
        waitUntil: "networkidle0",
      });
      await page.click("button::-p-text(Import spreadsheet)");
      const input = await page.waitForSelector("input#spreadsheet-import-file");
      if (!input) throw new Error("Missing spreadsheet picker");
      await input.uploadFile(
        resolve(
          UI_ROOT,
          "personal-finance-app/tests/fixtures/synthetic-history.xlsx",
        ),
      );
      const form = 'form[aria-label="Import spreadsheet history"]';
      const sheet = `${form} select[aria-label="Worksheet"]`;
      await page.waitForSelector(sheet, { timeout: 5000 });
      await page.select("#spreadsheet-import-kind", "income");
      const submit = `${form} button[type="submit"]:enabled`;
      expect(await page.$(submit)).toBeNull();
      await page.select(sheet, "1");
      await page.waitForSelector(submit, { timeout: 5000 });
      const review = await page.$eval(form, (node) => node.textContent);
      expect(review).toContain("Review 2 rows");
      expect(review).toContain("2024-02-29");
      const income = () =>
        page.evaluate(() => {
          const stored = JSON.parse(
            localStorage.getItem("assettracker:data:v2") ??
              localStorage.getItem("assettracker:data:v1") ??
              "{}",
          );
          return stored.data?.incomeHistory ?? stored.incomeHistory ?? [];
        });
      expect(await income()).toEqual([]);
      await page.select("#spreadsheet-import-owner", "member:sam");
      await page.locator(submit).setTimeout(5000).click();
      await page.waitForSelector(form, { hidden: true, timeout: 5000 });
      const saved = await income();
      expect(saved).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            date: "2024-01-31",
            amount: 1850,
            memberId: "sam",
          }),
          expect.objectContaining({
            date: "2024-02-29",
            amount: 1950,
            memberId: "sam",
          }),
          expect.objectContaining({ date: "2024-06-01", amount: 19200 }),
        ]),
      );
      expect(saved).toHaveLength(12);
    } finally {
      await context.close();
    }
  }, 30000);

  it("previews and imports a dated annual salary file in an isolated browser", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/imports`, {
        waitUntil: "networkidle0",
      });
      await page.click("button::-p-text(Import salary file)");
      const form = 'form[aria-label="Import salary history"]';
      await page.waitForSelector("#salary-history-file");
      await page.$eval("#salary-history-file", (input) => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File(
            ['Date,Salary\n2024-03-01,"£40,000"\n2024-01-01,38000'],
            "salary.csv",
            { type: "text/csv" },
          ),
        );
        (input as HTMLInputElement).files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const simple = `${form} input[type="checkbox"]`;
      await page.locator(simple).setTimeout(5000).click();
      const member = await page.$eval(
        "#salary-import-person",
        (select) => (select as HTMLSelectElement).options[1]?.value,
      );
      if (!member) throw new Error("Expected a household member");
      await page.select("#salary-import-person", member);
      await page.type("#salary-import-employer", "Fictional Co-op");
      await page.select("#salary-import-jurisdiction", "Wales");
      const submit = `${form} button[type="submit"]:enabled`;
      await page.waitForSelector(submit, { timeout: 5000 });
      const review = await page.$eval(form, (node) => node.textContent);
      expect(review).toContain("2024-01-01 to 2024-02-29");
      expect(review).toContain("GBP 40,000");
      await page.locator(submit).setTimeout(5000).click();
      await page.waitForSelector(
        '[aria-label="Delete salary record for Fictional Co-op from 2024-01-01"]',
        { timeout: 5000 },
      );
    } finally {
      await context.close();
    }
  }, 30000);

  it("reads a Vanguard PDF in the exported app and clears the review", async () => {
    const context = await browser().createBrowserContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/assettracker/imports`, {
        waitUntil: "domcontentloaded",
      });
      const input = await page.waitForSelector('input[name="statementPdf"]', {
        timeout: 10_000,
      });
      if (!input) throw new Error("Missing Vanguard file input");
      await input.evaluate((element) =>
        element.closest("details")?.querySelector("summary")?.click(),
      );
      await input.uploadFile(
        resolve(UI_ROOT, "personal-finance-app/tests/fixtures/transfer.pdf"),
      );
      const form = 'form:has(input[name="statementPdf"])';
      await page.click(`${form} button[type="submit"]`);
      await page.waitForFunction(
        () =>
          document.body.innerText.includes("Example Pensions") ||
          document.querySelector(
            'details:has(input[name="statementPdf"]) [role="alert"]',
          ),
        { timeout: 10_000 },
      );
      const text = await page.evaluate(() => document.body.innerText);
      expect(text).toContain("Example Pensions → Vanguard pension · £100.00");
      expect(text).not.toContain("EX01234");
      await page.click(`${form} button[type="reset"]`);
      await page.waitForFunction(
        () => !document.body.innerText.includes("Example Pensions"),
        { timeout: 5_000 },
      );
      expect(await input.evaluate((element) => element.value)).toBe("");
    } finally {
      await context.close();
    }
  }, 35_000);
});
