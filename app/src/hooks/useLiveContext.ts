import { useState } from "react";

// IPC promises can settle after live:reset, even after returning to the same
// idle HUD. A recording id alone cannot distinguish these two conversations.
export function useLiveContext() {
  const [context] = useState(() => {
    let generation = 0;
    function capture() {
      const current = generation;
      return () => current === generation;
    }
    function guard<T>(apply: (value: T) => void) {
      const active = capture();
      return (value: T) => { if (active()) apply(value); };
    }
    return { capture, guard, reset: () => { generation++; } };
  });
  return context;
}
