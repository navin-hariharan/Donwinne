// Editions of Donwinne. Production offers the established net classes (Petri nets, time and rates,
// and ambient nets); Experimental offers everything, including the classes still being worked on. The choice is
// made under Help > Edition. Both editions are the same build, with the same releases and updates;
// a new install starts in Production.
import type { NetClass } from "@pns/core";

export type Edition = "production" | "experimental";

export const EDITIONS: Edition[] = ["production", "experimental"];

export const EDITION_LABELS: Record<Edition, string> = {
  production: "Production",
  experimental: "Experimental",
};

export const EDITION_HELP: Record<Edition, string> = {
  production: "Petri nets, time and rates, and ambient nets.",
  experimental: "Every net class and tool, including those still being worked on.",
};

/** The net classes Production offers: the "Petri nets", "Time and rates" and "Ambient" groups. */
export const PRODUCTION_CLASSES: readonly NetClass[] = ["pt", "xpt", "coloured", "timed", "stochastic", "continuous", "hybrid", "apn", "tapn"];

export function classInEdition(netClass: NetClass, edition: Edition): boolean {
  return edition === "experimental" || PRODUCTION_CLASSES.includes(netClass);
}


export function isEdition(v: unknown): v is Edition {
  return v === "production" || v === "experimental";
}
