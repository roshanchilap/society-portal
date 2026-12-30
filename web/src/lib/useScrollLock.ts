import { useEffect } from "react";

let lockCount = 0;
let previousOverflow = "";

/**
 * Locks document body scrolling while `locked` is true.
 * Uses a reference counter so stacked/nested modals keep scroll locked
 * until the last modal closes.
 */
export function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    if (lockCount === 0) {
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    lockCount += 1;
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.body.style.overflow = previousOverflow;
      }
    };
  }, [locked]);
}
