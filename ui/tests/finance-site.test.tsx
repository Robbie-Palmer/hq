import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import FinanceLayout from "@/finance-site/app/layout";
import config from "@/finance-site/next.config.mjs";

vi.mock("@/app/globals.css", () => ({}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/assettracker",
}));

it("renders the finance export without personal-site navigation", () => {
  expect(config.output).toBe("export");
  const html = renderToStaticMarkup(
    <FinanceLayout>
      <main>Household accounts</main>
    </FinanceLayout>,
  );
  expect(html).toContain('<html lang="en-GB">');
  expect(html).toContain("<main>Household accounts</main>");
  expect(html).not.toContain("/recipes");
  expect(html).not.toContain("/projects");
});
