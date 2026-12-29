import { Component, ReactNode } from "react";
import { emptyNet } from "@pns/core";
import { serializeNet } from "@pns/io";
import { downloadText, fileNameFor } from "./fileOps";
import { loadNet, useStore } from "./store";

/**
 * Takes the place of the app when drawing it fails, which would leave an empty page otherwise, and
 * again after each reload, because the model is kept for the next start.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  private save = () => {
    const { net } = useStore.getState();
    downloadText(fileNameFor(net.name, ".pns.json"), serializeNet(net), "application/json", "json");
  };

  private startEmpty = () => {
    loadNet(emptyNet("pt"), null);
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" style={{ maxWidth: 560, margin: "10vh auto", padding: 20, fontFamily: "system-ui, sans-serif" }}>
        <h1>Something went wrong</h1>
        <p>Donwinne could not draw this model. The model itself is not lost: save a copy of it before you go on.</p>
        <p>
          <code>{error.message}</code>
        </p>
        <p style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button onClick={this.save}>Save a copy</button>
          <button onClick={() => this.setState({ error: null })}>Try again</button>
          <button onClick={this.startEmpty}>Start with an empty net</button>
        </p>
      </div>
    );
  }
}
