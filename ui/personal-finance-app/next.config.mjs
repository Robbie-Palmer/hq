export default {
  output: "export",
  env: { NEXT_PUBLIC_FINANCE_STANDALONE: "true" },
  transpilePackages: ["@hq/ui"],
  images: { unoptimized: true },
};
