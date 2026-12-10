import { defineConfig } from "vite";

const target = process.env.BACKEND_ORIGIN || "http://127.0.0.1:3000";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    strictPort: true,
    proxy: {
      // The API validates the browser's Origin against its original Host.
      "^/(?:api|oauth|health)(?:/|\\?|$)": { target, changeOrigin: false },
    },
  },
  build: {
    assetsInlineLimit: 0,
  },
});
