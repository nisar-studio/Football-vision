import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, "/");
          if (
            normalized.includes("vite/preload-helper") ||
            normalized.includes("commonjsHelpers")
          ) {
            return "react-vendor";
          }
          if (!normalized.includes("/node_modules/")) {
            return undefined;
          }
          if (normalized.includes("/node_modules/three/")) {
            return "three-core";
          }
          if (
            normalized.includes("/node_modules/@react-three/fiber/") ||
            normalized.includes("/node_modules/@react-three/drei/")
          ) {
            return "r3f-ecosystem";
          }
          if (normalized.includes("/node_modules/gsap/")) {
            return "animation-vendor";
          }
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/react-router/") ||
            normalized.includes("/node_modules/react-router-dom/") ||
            normalized.includes("/node_modules/scheduler/") ||
            normalized.includes("/node_modules/zustand/")
          ) {
            return "react-vendor";
          }
          return undefined;
        },
      },
    },
  },
});
