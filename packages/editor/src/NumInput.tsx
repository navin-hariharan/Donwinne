import React, { useState } from "react";

interface Range {
  min?: number;
  max?: number;
  integer?: boolean;
}

/** The number that a text stands for, if it is one in the range. */
export function numberIn(text: string, { min = -Infinity, max = Infinity, integer }: Range): number | undefined {
  const v = Number(text);
  return text.trim() !== "" && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)) ? v : undefined;
}

/**
 * The text being typed into a field, until the field is left and shows the value in use again. With
 * another text than that, the field is made anew then (by its key): the browser's own undo, which
 * reaches fields that have been left too, would put parts of both together.
 */
export function useDraft(value: string) {
  const [draft, setDraft] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const leave = () => {
    if (draft !== null && draft !== value) setKey(key + 1);
    setDraft(null);
  };
  return { draft, setDraft, leave, key };
}

type Props = Range & { style?: React.CSSProperties; label?: string; title?: string; placeholder?: string; disabled?: boolean } & (
    | { optional?: false; value: number; onChange: (v: number) => void }
    /** May be left empty, which gives undefined. */
    | { optional: true; value: number | undefined; onChange: (v: number | undefined) => void }
  );

/**
 * A number box that lets you type freely (even clear it) and only passes on values in range;
 * on leaving the box it shows the value in use again.
 */
export function NumInput(props: Props) {
  const { min = -Infinity, max = Infinity, integer, style, label, title, placeholder, disabled } = props;
  const shown = String(props.value ?? "");
  const { draft, setDraft, leave, key } = useDraft(shown);
  const fits = (text: string) => (props.optional && !text.trim()) || numberIn(text, { min, max, integer }) !== undefined;
  return (
    <input
      key={key}
      type="number"
      min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined}
      step={integer ? 1 : "any"}
      className={draft !== null && !fits(draft) ? "invalid" : ""}
      title={title ?? (Number.isFinite(max) ? `From ${min} to ${max}` : Number.isFinite(min) ? `At least ${min}` : undefined)}
      aria-label={label}
      placeholder={placeholder}
      disabled={disabled}
      style={style}
      value={draft ?? shown}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const v = numberIn(text, { min, max, integer });
        if (v !== undefined) props.onChange(v);
        // A text that is no number (yet) reads as empty here, but is not meant to be.
        else if (props.optional && !text.trim() && !e.target.validity.badInput) props.onChange(undefined);
      }}
      onBlur={leave}
    />
  );
}
