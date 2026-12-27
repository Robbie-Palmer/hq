import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import FinanceLayout from "@/personal-finance-app/app/layout";
import config from "@/personal-finance-app/next.config.mjs";

vi.mock("@/personal-finance-app/app/globals.css", () => ({}));

it("renders the finance export without personal-site navigation", () => {
  expect(config.output).toBe("export");
  expect(config.env.NEXT_PUBLIC_FINANCE_STANDALONE).toBe("true");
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
