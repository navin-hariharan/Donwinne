// Bridge between the editor and the desktop shell. In the browser `window.pnsDesktop` is undefined
// and the editor falls back to downloads, file inputs and keyboard shortcuts.

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface OpenedFile {
  path: string;
  name: string;
  content: string;
}

export type MenuCommand =
  | "new-pt"
  | "new-xpt"
  | "new-coloured"
  | "open"
  | "save"
  | "save-as"
  | "import-pnml"
  | "export-pnml"
  | "export-svg"
  | "export-png"
  | "undo"
  | "redo"
  | "delete"
  | "select-all"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "zoom-selection"
  | "about"
  | "new"
  | "import"
  | "print"
  | "duplicate"
  | "find"
  | "help"
  | "layout"
  | "group"
  | "toggle-minimap"
  | "reachability"
  | "simulate"
  | "unfold"
  | "reverse"
  | "dual"
  | "analyse"
  | "elements"
  | "new-apn"
  | "ctl"
  | "slice"
  | "framework"
  | "docs"
  | "ambient:crg"
  | "ambient:props"
  | "ambient:construct"
  | "ambient:equivalence"
  | "ambient:blocks"
  | "ambient:compose"
  | "edition:production"
  | "edition:experimental"
  | `export:${string}`;

/**
 * Where the desktop app's updater is. In automatic mode (the default) updates download quietly and
 * install when the app restarts; in "ask" mode the person chooses whether to download each one.
 */
export type UpdateStatus =
  | { state: "idle" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string; percent: number; quiet: boolean }
  | { state: "ready"; version: string }
  | { state: "error"; message: string };

/** What the person chose in the update banner. */
export type UpdateAction = "download" | "restart" | "later" | "open-page";

export interface DesktopBridge {
  /** Show an open dialog and read the chosen file as UTF-8 text. Null if cancelled. */
  openFile(filters: FileFilter[]): Promise<OpenedFile | null>;
  /** Write text to `path`, or show a save dialog first when `path` is null. Null if cancelled. */
  saveFile(path: string | null, content: string, suggestedName: string, filters: FileFilter[]): Promise<{ path: string; name: string } | null>;
  /** Show a save dialog and write text or binary data. False if cancelled. */
  exportFile(suggestedName: string, data: string | Uint8Array, filters: FileFilter[]): Promise<boolean>;
  /** Subscribe to application menu commands. Returns an unsubscribe function. */
  onMenu(cb: (command: MenuCommand) => void): () => void;
  /** Tell the shell whether there are unsaved changes, so it can confirm before closing. */
  setDirty(dirty: boolean): void;
  setTitle(title: string): void;
  /** Files handed over by the OS (command line, double-click, macOS open-file). */
  onOpenPath?(cb: (file: OpenedFile) => void): () => void;
  /** Follow the app updater (the current status arrives right after subscribing). */
  onUpdate?(cb: (status: UpdateStatus) => void): () => void;
  /** Answer the update banner. */
  updateAction?(action: UpdateAction): void;
  /**
   * Tell the shell which edition is chosen (Help > Edition), so its menus match and the updater
   * follows production releases or experimental builds.
   */
  setEdition?(edition: "production" | "experimental"): void;
  /**
   * The edition chosen in the installer or under Help > Edition, which the page starts in; `ask` on the
   * installed app's first start on macOS and Linux, whose installers cannot ask.
   */
  getEdition?(): Promise<{ edition: "production" | "experimental"; ask: boolean }>;
}

declare global {
  interface Window {
    pnsDesktop?: DesktopBridge;
  }
}

export const desktop = (): DesktopBridge | undefined => (typeof window !== "undefined" ? window.pnsDesktop : undefined);
