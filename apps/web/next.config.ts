import type { NextConfig } from "next";

export default {
  transpilePackages: ["@nenos/client"],
  // `pnpm check` type-checks with the compiler the other packages use.
  typescript: { ignoreBuildErrors: true },
  poweredByHeader: false,
  headers: async () => [{
    source: "/:path*",
    headers: [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Content-Type-Options", value: "nosniff" },
    ],
  }],
} satisfies NextConfig;
