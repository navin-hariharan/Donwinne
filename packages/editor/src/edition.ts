// Editions of Donwinne. Production offers the established net classes (Petri nets, and time and
// rates); Experimental offers everything, including the classes still being worked on. The choice is
// made under Help > Edition. On the desktop it also picks where updates come from: production
// releases, or the experimental builds of the `experimental` branch.
import type { NetClass } from "@pns/core";
import { APP_VERSION } from "./version";

export type Edition = "production" | "experimental";

export const EDITIONS: Edition[] = ["production", "experimental"];

export const EDITION_LABELS: Record<Edition, string> = {
  production: "Production",
  experimental: "Experimental",
};

export const EDITION_HELP: Record<Edition, string> = {
  production: "Petri nets, and time and rates. Updates come from production releases.",
  experimental: "Every net class and tool, including those still being worked on. Updates come from experimental builds.",
};

/** The net classes Production offers: the "Petri nets" and "Time and rates" groups. */
export const PRODUCTION_CLASSES: readonly NetClass[] = ["pt", "xpt", "coloured", "timed", "stochastic", "continuous", "hybrid"];

export function classInEdition(netClass: NetClass, edition: Edition): boolean {
  return edition === "experimental" || PRODUCTION_CLASSES.includes(netClass);
}

/** The edition a build starts in: experimental builds (versions like 0.4.6-experimental.12) start in Experimental. */
export function defaultEdition(version: string = APP_VERSION): Edition {
  return /-experimental(\.|$)/.test(version) ? "experimental" : "production";
}

export function isEdition(v: unknown): v is Edition {
  return v === "production" || v === "experimental";
}
