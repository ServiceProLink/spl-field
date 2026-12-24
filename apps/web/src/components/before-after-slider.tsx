"use client";

import { useEffect, useRef, useState } from "react";

export function BeforeAfterSlider({
  beforeSrc,
  afterSrc,
  beforeAlt = "Before",
  afterAlt = "After",
}: {
  beforeSrc: string;
  afterSrc: string;
  beforeAlt?: string;
  afterAlt?: string;
}) {
  const [value, setValue] = useState(50);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className="relative aspect-[4/3] overflow-hidden rounded-xl border border-line bg-ink" data-testid="before-after-slider">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img alt={afterAlt} className="absolute inset-0 h-full w-full object-cover" src={afterSrc} />
      <div className="absolute inset-y-0 left-0 overflow-hidden border-r-2 border-white" style={{ width: `${value}%` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img alt={beforeAlt} className="h-full max-w-none object-cover" style={{ width: width || "100%" }} src={beforeSrc} />
      </div>
      <span className="absolute left-2 top-2 rounded-full bg-[#0d2b4e]/75 px-2 py-0.5 text-[10px] font-bold text-white">Before</span>
      <span className="absolute right-2 top-2 rounded-full bg-[#0d2b4e]/75 px-2 py-0.5 text-[10px] font-bold text-white">After</span>
      <input
        aria-label="Compare before and after floor preview"
        className="absolute inset-x-3 bottom-3 z-10"
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(event) => setValue(Number(event.target.value))}
      />
    </div>
  );
}
