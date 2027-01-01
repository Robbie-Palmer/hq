import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { legacyADRAliases } from "@/content/adr-aliases";

const OUT_DIR = path.resolve(__dirname, "../../out");
const SITEMAP_PATH = path.join(OUT_DIR, "sitemap.xml");
const SITE_URL = "https://robbiepalmer.me";
const LEGACY_ADR_ALIAS_PATHS = new Set(
  legacyADRAliases.map(({ alias }) => {
    const [projectSlug, adrSlug] = alias.split(":");
    return `projects/${projectSlug}/adrs/${adrSlug}`;
  }),
);

// Static, non-page HTML artifacts served from /public (e.g. the embedded recipe
// design prototype) — versioned and served, but not navigable pages, so they
// are intentionally excluded from the sitemap.
const STATIC_ASSET_SEGMENTS = new Set(["recipe-site-design"]);

// Compatibility and interactive app pages marked noindex — served but kept
// out of the sitemap on purpose.
const NOINDEX_PAGES = new Set([
  "annotation-workbench",
  "initiatives",
  "recipes/admin/terms",
  "recipes/add",
  "recipes/cooks",
  "recipes/discover",
  "recipes/edit",
  "recipes/import",
  "recipes/kitchen",
  "recipes/log",
  "recipes/notifications",
  "recipes/offline",
  "recipes/onboarding",
  "recipes/planning",
  "recipes/profile",
  "recipes/saved",
  "recipes/settings",
  "recipes/settings/agents/approve",
  "recipes/shopping",
  "wedding-planner",
]);

function expectedUrlForFile(
  file: string,
  projectAliasPaths: string[],
): string | null {
  let relativePath = path.relative(OUT_DIR, file).replace(/\\/g, "/");
  const topLevelSegment = relativePath.split("/")[0];
  const fileNameWithoutExt = relativePath.replace(/\.html$/, "");
  const excluded =
    (topLevelSegment && STATIC_ASSET_SEGMENTS.has(topLevelSegment)) ||
    topLevelSegment === "wedding-planner" ||
    NOINDEX_PAGES.has(fileNameWithoutExt) ||
    LEGACY_ADR_ALIAS_PATHS.has(fileNameWithoutExt) ||
    projectAliasPaths.some(
      (aliasPath) =>
        fileNameWithoutExt === aliasPath ||
        fileNameWithoutExt.startsWith(`${aliasPath}/`),
    ) ||
    fileNameWithoutExt.endsWith("/deck/presenter");
  if (excluded) return null;

  relativePath = relativePath
    .replace(/index\.html$/, "")
    .replace(/\.html$/, "")
    .replace(/\/$/, "");
  return relativePath ? `${SITE_URL}/${relativePath}` : SITE_URL;
}

describe("Sitemap Integration Test", () => {
  it.each(["assettracker", "finance"])("does not export /%s", (route) => {
    for (const suffix of ["", ".html", ".txt"]) {
      expect(fs.existsSync(path.join(OUT_DIR, route + suffix))).toBe(false);
    }
  });

  it("keeps every private wedding route out of the sitemap and marked noindex", () => {
    const sitemap = fs.readFileSync(SITEMAP_PATH, "utf8");
    const files = findAllHtmlFiles(path.join(OUT_DIR, "wedding-planner"));
    expect(files.length).toBeGreaterThan(0);
    files.push(path.join(OUT_DIR, "wedding-planner.html"));
    for (const file of files) {
      const route = path
        .relative(OUT_DIR, file)
        .replace(/\\/g, "/")
        .replace(/\.html$/, "");
      expect(sitemap).not.toContain(`<loc>${SITE_URL}/${route}</loc>`);
      expect(fs.readFileSync(file, "utf8"), route).toMatch(
        /<meta name="robots" content="noindex, nofollow"/,
      );
    }
  });

  it("should have a sitemap.xml that includes all generated pages", () => {
    expect(
      fs.existsSync(SITEMAP_PATH),
      "sitemap.xml not found. Ensure build has been run.",
    ).toBe(true);
    const sitemapContent = fs.readFileSync(SITEMAP_PATH, "utf8");
    const urls = new Set<string>();
    const urlRegex = /<loc>(.*?)<\/loc>/g;
    let match = urlRegex.exec(sitemapContent);
    while (match !== null) {
      if (match[1]) {
        urls.add(match[1]);
      }
      match = urlRegex.exec(sitemapContent);
    }
    const htmlFiles = findAllHtmlFiles(OUT_DIR);
    const projectAliasPaths = findProjectAliasPaths(OUT_DIR);
    const missingUrls: string[] = [];
    htmlFiles.forEach((file) => {
      const expectedUrl = expectedUrlForFile(file, projectAliasPaths);
      if (!expectedUrl) return;
      if (!urls.has(expectedUrl)) {
        missingUrls.push(`${file} -> ${expectedUrl}`);
      }
    });

    expect(missingUrls).toEqual([]);
    expect(urls).not.toContain(`${SITE_URL}/initiatives`);
    expect(
      [...urls].some((url) => url.startsWith(`${SITE_URL}/initiatives/`)),
    ).toBe(true);
  });
});

function findAllHtmlFiles(dir: string): string[] {
  let results: string[] = [];
  const list = fs.readdirSync(dir);
  for (const file of list) {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      results = results.concat(findAllHtmlFiles(filePath));
    } else {
      if (file.endsWith(".html") && file !== "404.html") {
        results.push(filePath);
      }
    }
  }
  return results;
}

function findProjectAliasPaths(outDir: string): string[] {
  const projectsDir = path.join(outDir, "projects");
  return fs
    .readdirSync(projectsDir)
    .filter((file) => file.endsWith(".html"))
    .map((file) => `projects/${file.replace(/\.html$/, "")}`)
    .filter((routePath) => isProjectAliasPage(projectsDir, routePath));
}

function isProjectAliasPage(projectsDir: string, routePath: string): boolean {
  const slug = routePath.replace(/^projects\//, "");
  const file = path.join(projectsDir, `${slug}.html`);
  const canonicalUrl = new RegExp(
    `<link rel="canonical" href="(${SITE_URL}/projects/[^/"]+)"`,
  ).exec(fs.readFileSync(file, "utf8"))?.[1];
  return (
    canonicalUrl !== undefined && canonicalUrl !== `${SITE_URL}/${routePath}`
  );
}
