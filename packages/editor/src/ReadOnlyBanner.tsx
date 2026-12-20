import { readOnly, readOnlyText, setEdition, useStore } from "./store";

/**
 * Shown while the Production edition has a model of a hidden class open (Help > Edition): the model is
 * read-only, and one click switches to the Experimental edition to edit it.
 */
export function ReadOnlyBanner() {
  const edition = useStore((s) => s.edition);
  const net = useStore((s) => s.net);
  if (!readOnly({ edition, net })) return null;
  return (
    <div className="readonly-banner" role="status" data-testid="readonly-banner">
      <span className="update-text">{readOnlyText(net.netClass)}</span>
      <span className="update-buttons">
        <button className="primary" onClick={() => setEdition("experimental")}>
          Switch to Experimental
        </button>
      </span>
    </div>
  );
}
