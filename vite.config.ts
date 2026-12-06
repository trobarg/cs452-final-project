import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "web",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    // The API runs separately (server/src/index.ts); the UI calls it through this proxy.
    proxy: { "/api": "http://127.0.0.1:3001" },
  },
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
  },
});
