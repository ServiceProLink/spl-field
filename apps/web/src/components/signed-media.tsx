"use client";

import { useEffect, useState, type ReactNode } from "react";
import { mediaUrls } from "@/lib/media";
import { BeforeAfterSlider } from "@/components/before-after-slider";

export function SignedImage({ path, alt, className }: { path: string; alt: string; className?: string }) {
  const media = useSignedMedia(path);
  // eslint-disable-next-line @next/next/no-img-element
  return <img alt={alt} className={className} src={media.url || undefined} referrerPolicy="no-referrer" onError={() => { if (media.url) media.retry(); }} />;
}

function useSignedMedia(path: string | null) {
  const [state, setState] = useState<{ path: string; url: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    let loadedAt = Date.now();
    const load = (force = false) => {
      void mediaUrls.get(path, force).then((url) => {
        if (!live) return;
        loadedAt = Date.now();
        setState({ path, url });
      }).catch(() => {
        if (live) setState((previous) => (previous?.path === path ? previous : { path, url: "" }));
      });
    };
    load(attempt > 0);
    const timer = setInterval(() => load(), 8 * 60_000);
    const visible = () => {
      if (document.visibilityState === "visible" && Date.now() - loadedAt >= 8 * 60_000) load();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [path, attempt]);
  return {
    url: path && state?.path === path ? state.url : "",
    retry: () => { if (attempt === 0) setAttempt(1); },
  };
}

export function SignedMediaLink({ path, alt, imageClassName, linkClassName, children }: {
  path: string; alt?: string; imageClassName?: string; linkClassName?: string; children?: ReactNode;
}) {
  const media = useSignedMedia(path);
  return (
    <a
      href={media.url || undefined}
      target="_blank"
      rel="noreferrer"
      className={linkClassName}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        const tab = window.open("about:blank", "_blank");
        if (tab) tab.opener = null;
        void mediaUrls.get(path).then((url) => {
          if (tab) tab.location.replace(url);
          else window.location.assign(url);
        }).catch(() => { tab?.close(); });
      }}
      onMouseEnter={() => { void mediaUrls.get(path).catch(() => undefined); }}
    >
      {children}
      {alt !== undefined ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img alt={alt} className={imageClassName} src={media.url || undefined} referrerPolicy="no-referrer" onError={() => { if (media.url) media.retry(); }} />
      ) : null}
    </a>
  );
}

export function SignedVisualizerSlider({ id, beforeAlt, afterAlt }: { id: string; beforeAlt?: string; afterAlt?: string }) {
  const before = useSignedMedia("/visualizer/" + id + "/before/content");
  const after = useSignedMedia("/visualizer/" + id + "/after/content");
  if (!before.url || !after.url) return <div className="relative aspect-[4/3] overflow-hidden rounded-xl border border-line bg-ink" />;
  return <BeforeAfterSlider beforeSrc={before.url} afterSrc={after.url} {...(beforeAlt ? { beforeAlt } : {})} {...(afterAlt ? { afterAlt } : {})} />;
}
