import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const PRODUCTION_API_URL = "https://serviceprolink-api.fly.dev";
const configuredApi = process.env.NEXT_PUBLIC_API_URL?.trim() ?? "";
const localApi = !configuredApi || /localhost|127\.0\.0\.1/.test(configuredApi);
const apiUrl = process.env.NODE_ENV === "production" && localApi ? PRODUCTION_API_URL : configuredApi || "http://127.0.0.1:4310";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_API_URL: apiUrl,
  },
  transpilePackages: ["@serviceprolink/shared"],
  output: "standalone",
  outputFileTracingRoot: path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."),
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  devIndicators: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
