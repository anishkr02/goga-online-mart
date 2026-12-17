"use client";

import { forwardRef, useId, useState, type ComponentPropsWithoutRef } from "react";

type Props = ComponentPropsWithoutRef<"input"> & {
  hint: string;
  digits?: number;
  mobile?: boolean;
};

// Keep codes as strings so that leading zeroes survive typing, paste and FormData.
export const GuidedInput = forwardRef<HTMLInputElement, Props>(function GuidedInput(
  { hint, mobile, digits, onChange, onBlur, ...props },
  ref,
) {
  const id = useId();
  const [error, setError] = useState("");
  const size = mobile ? 10 : digits;
  const limit = size ?? props.maxLength;

  function message(el: HTMLInputElement) {
    const value = el.value;
    if (!value && !el.required) return "";
    if (mobile && value && !/^[6-9]/.test(value))
      return "Enter 10 digits starting with 6, 7, 8 or 9.";
    if (size && value.length !== size)
      return `Enter all ${size} digits. You entered ${value.length}.`;
    if (props.minLength && value.length < props.minLength)
      return hint + " You entered " + value.length + ".";
    if (
      !value ||
      (limit && value.length > limit) ||
      el.validity.typeMismatch ||
      el.validity.patternMismatch
    )
      return hint;
    return "";
  }

  function validate(el: HTMLInputElement, show: boolean) {
    const issue = message(el);
    el.setCustomValidity(issue);
    setError(show ? issue : "");
  }

  return (
    <>
      <input
        {...props}
        ref={ref}
        type={mobile ? "tel" : props.type}
        autoComplete={mobile ? "tel-national" : props.autoComplete}
        inputMode={size ? "numeric" : props.inputMode}
        minLength={size ?? props.minLength}
        maxLength={limit}
        pattern={mobile ? "[6-9][0-9]{9}" : size ? `[0-9]{${size}}` : props.pattern}
        aria-describedby={id}
        aria-invalid={!!error}
        onPaste={(e) => {
          if (!limit) return;
          const el = e.currentTarget;
          const raw = e.clipboardData.getData("text");
          let text = raw;
          if (size) {
            text = raw.replace(/[\s-]/g, "");
            if (mobile) text = text.replace(/[()]/g, "").replace(/^\+?91(?=\d{10}$)/, "");
          }
          const start = el.selectionStart ?? el.value.length;
          const end = el.selectionEnd ?? start;
          if ((size && !/^\d+$/.test(text)) || el.value.length - end + text.length > limit) {
            e.preventDefault();
            setError("Paste rejected. " + hint);
            return;
          }
          if (text !== raw) {
            e.preventDefault();
            el.setRangeText(text, start, end, "end");
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }}
        onChange={(e) => {
          const el = e.currentTarget;
          if (size) {
            const caret = el.selectionStart ?? el.value.length;
            const position = el.value.slice(0, caret).replace(/\D/g, "").length;
            if (/\D/.test(el.value)) {
              el.value = el.value.replace(/\D/g, "");
              el.setSelectionRange(position, position);
            }
          }
          validate(el, !!error || !!(mobile && /^[0-5]/.test(el.value)));
          onChange?.(e);
        }}
        onBlur={(e) => {
          validate(e.currentTarget, true);
          onBlur?.(e);
        }}
        onInvalid={(e) => validate(e.currentTarget, true)}
      />
      <span
        id={id}
        aria-live="polite"
        className={
          error
            ? "block text-xs leading-5 font-medium text-red-700"
            : "block text-xs leading-5 font-normal text-slate-600"
        }
      >
        {error || hint}
      </span>
    </>
  );
});

export const mobileHint = "India (+91) · Enter 10 digits starting with 6–9.";
