import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
// Tailwind is used only by the Overview dashboard (src/pages/app/overview/overview.css), without its reset.
import tailwindcss from "@tailwindcss/vite";

const API_PORT = Number(process.env.PORT ?? 3001);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { "/api": { target: `http://localhost:${API_PORT}`, changeOrigin: false } },
  },
  build: { outDir: "dist", sourcemap: false },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
