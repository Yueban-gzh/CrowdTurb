import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
const backend = process.env.CROWDTURB_STUDIO_API || "http://127.0.0.1:8775";
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^three$/,
        replacement: fileURLToPath(
          new URL(
            "./node_modules/three/build/three.module.js",
            import.meta.url,
          ),
        ),
      },
    ],
  },
  server: {
    fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
    proxy: { "/api": { target: backend, changeOrigin: true } },
  },
  preview: {
    host: "127.0.0.1",
    port: 8873,
    proxy: { "/api": { target: backend, changeOrigin: true } },
  },
  build: {
    chunkSizeWarningLimit: 850,
    rollupOptions: {
      output: {
        // Keep the renderer cacheable across Studio UI changes.
        manualChunks(id) {
          if (id.includes("/node_modules/three/")) return "three";
        },
      },
    },
  },
});
