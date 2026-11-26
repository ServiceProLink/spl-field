import { API_URL, DEMO_MODE } from "@/lib/api";
import { BUILD_TAG } from "@/lib/build-tag";

type Row = Record<string, string | number | boolean | null>;

/**
 * Demo-only drag diagnostics. Records every pointer / mouse / native-drag event the window sees
 * during one card drag (move events are sampled), then posts the trace to the demo API, which logs it.
 * Only the card number and stage names are sent: no customer names or contact details.
 */
export class DragTrace {
  private rows: Row[] = [];
  private t0 = performance.now();
  private moves = 0;
  private sent = false;
  private meta: Row;
  private detach: () => void = () => undefined;

  constructor(meta: Row) {
    this.meta = meta;
    if (!DEMO_MODE || typeof window === "undefined") return;
    const types = ["pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "mousedown", "mousemove", "mouseup", "dragstart", "dragend", "drop", "contextmenu", "touchstart", "touchend", "touchcancel", "click", "blur", "scroll", "wheel"];
    const listener = (event: Event) => this.event(event);
    types.forEach((type) => window.addEventListener(type, listener, { capture: true, passive: true }));
    this.detach = () => types.forEach((type) => window.removeEventListener(type, listener, { capture: true }));
  }

  private stamp() {
    return Math.round(performance.now() - this.t0);
  }

  event(event: Event) {
    const isMove = event.type === "pointermove" || event.type === "mousemove" || event.type === "scroll" || event.type === "wheel";
    if (isMove) {
      this.moves += 1;
      if (this.moves > 6 && this.moves % 15 !== 0) return;
    }
    if (this.rows.length > 220) return;
    const pointer = event as PointerEvent;
    const target = event.target instanceof Element ? event.target : null;
    const column = target?.closest<HTMLElement>("[data-stage]")?.dataset.stage ?? null;
    this.rows.push({
      t: this.stamp(),
      type: event.type,
      pt: typeof pointer.pointerType === "string" ? pointer.pointerType : null,
      id: typeof pointer.pointerId === "number" ? pointer.pointerId : null,
      btn: typeof pointer.button === "number" ? pointer.button : null,
      btns: typeof pointer.buttons === "number" ? pointer.buttons : null,
      x: typeof pointer.clientX === "number" ? Math.round(pointer.clientX) : null,
      y: typeof pointer.clientY === "number" ? Math.round(pointer.clientY) : null,
      primary: typeof pointer.isPrimary === "boolean" ? pointer.isPrimary : null,
      cancelable: event.cancelable,
      prevented: event.defaultPrevented,
      tag: target ? target.tagName.toLowerCase() : null,
      col: column,
    });
  }

  note(what: string, extra: Row = {}) {
    if (this.rows.length > 240) return;
    this.rows.push({ t: this.stamp(), type: `note:${what}`, ...extra });
  }

  /** Stop listening shortly after the drag ends (to catch trailing events), then send. */
  send(result: Row) {
    if (this.sent || !DEMO_MODE) return;
    this.sent = true;
    window.setTimeout(() => {
      this.detach();
      const body = JSON.stringify({
        build: BUILD_TAG,
        page: window.location.pathname,
        viewport: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`,
        moves: this.moves,
        ...this.meta,
        ...result,
        events: this.rows,
      });
      try {
        void fetch(`${API_URL}/debug/drag-trace`, { method: "POST", body, keepalive: body.length < 60000, headers: { "content-type": "text/plain" } }).catch(() => undefined);
      } catch {
        /* diagnostics never block the board */
      }
    }, 700);
  }
}
