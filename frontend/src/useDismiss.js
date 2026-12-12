import { useEffect, useRef } from "react";

/** Calls onDismiss on Escape or on a click outside the returned ref, while open. */
export function useDismiss(open, onDismiss) {
  const ref = useRef(null);
  const latest = useRef(onDismiss);

  useEffect(() => {
    latest.current = onDismiss;
  });

  useEffect(() => {
    if (!open) return undefined;
    function onPointer(e) {
      if (ref.current && !ref.current.contains(e.target)) latest.current();
    }
    function onKey(e) {
      if (e.key === "Escape") latest.current();
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return ref;
}
