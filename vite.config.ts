import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const API_PORT = Number(process.env.PORT ?? 3001);

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": { target: `http://localhost:${API_PORT}`, changeOrigin: false } },
  },
  build: { outDir: "dist", sourcemap: false },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
