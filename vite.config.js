import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  // one character outside Latin-1 (an arrow, a curly quote) makes the browser keep a script's whole text at two bytes
  // per character: with those written as escapes it's half the size in memory. esbuild leaves the ones in regular
  // expressions alone: write those as \u.... in the source
  esbuild: { charset: "ascii" },
  build: {
    rollupOptions: {
      // Two pages: the app itself, and the native always-on-top PiP
      // window (see pip.html / enterNativePip in playback-controls.js).
      input: {
        main: resolve(__dirname, "index.html"),
        pip: resolve(__dirname, "pip.html"),
      },
    },
  },
});
