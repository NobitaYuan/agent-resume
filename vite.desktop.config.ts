import { createConfig } from "./vite.config";

// TanStack prerenders by reloading the config file without the CLI mode.
// A separate entry keeps both build and prerender on the desktop assets.
export default createConfig(true);
