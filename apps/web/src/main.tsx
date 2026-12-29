import React from "react";
import { createRoot } from "react-dom/client";
import { App, useStore } from "@pns/editor";
import "@pns/editor/src/styles.css";
import { registerServiceWorker } from "./registerServiceWorker";

const env = (import.meta as unknown as { env: { DEV: boolean; MODE: string } }).env;

// Handy for end-to-end tests and debugging in development builds (the dev server, or `vite build --mode development`).
if (env.DEV || env.MODE === "development") (window as unknown as { pns: typeof useStore }).pns = useStore;

if (!env.DEV) registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
