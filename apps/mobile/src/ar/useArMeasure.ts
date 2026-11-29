import { useEffect, useState } from "react";
import { arSupport, FALLBACK_HINT, measureWithAr } from "./arMeasure";
import type { ArMeasureOptions, ArSupport } from "./types";

/** Screen hook: whether to show "Measure with AR", and a start() that returns a MeasuredArea or null. */
export function useArMeasure() {
  const [support, setSupport] = useState<ArSupport | null>(null);
  useEffect(() => {
    let live = true;
    arSupport().then((value) => { if (live) setSupport(value); });
    return () => { live = false; };
  }, []);
  return {
    available: Boolean(support?.supported),
    lidar: Boolean(support?.lidar),
    reason: support?.reason ?? null,
    fallbackHint: FALLBACK_HINT,
    start: (options: ArMeasureOptions) => measureWithAr(options),
  };
}
