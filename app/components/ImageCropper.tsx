import { useRef, useState, type ReactNode } from "react";
import { cropStyle } from "~/components/CroppedImage";
import { BANNER_ASPECT, type ImageCrop } from "~/lib/eventExtras";

const MAX_ZOOM = 4;

/** The largest banner-shaped crop that fits the image (zoom 1), as fractions of its size. */
function baseSize(natural: { width: number; height: number }) {
  const imageAspect = natural.width / natural.height;
  return imageAspect > BANNER_ASPECT
    ? { w: BANNER_ASPECT / imageAspect, h: 1 } // wider than the banner: full height
    : { w: 1, h: imageAspect / BANNER_ASPECT }; // taller: full width
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function centredCrop(natural: { width: number; height: number }): ImageCrop {
  const { w, h } = baseSize(natural);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

type Props = {
  src: string;
  crop: ImageCrop | null;
  onChange: (crop: ImageCrop) => void;
  /** Buttons etc. drawn over the bottom-right corner of the frame. */
  children?: ReactNode;
};

/**
 * Drag to move and slide to zoom an image inside the 21:9 banner frame. The
 * result is a crop rectangle (fractions of the original image), so the
 * original stays intact and can be re-cropped later.
 */
export function ImageCropper({ src, crop, onChange, children }: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; start: ImageCrop } | null>(null);
  const [dragging, setDragging] = useState(false);

  const current = crop ?? (natural ? centredCrop(natural) : null);
  const base = natural ? baseSize(natural) : null;
  const zoom = current && base ? base.w / current.w : 1;

  function setZoom(z: number) {
    if (!current || !base) return;
    const w = base.w / z;
    const h = base.h / z;
    // Zoom around the centre of the current view.
    const cx = current.x + current.w / 2;
    const cy = current.y + current.h / 2;
    onChange({ w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) });
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!current || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, label, input")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, start: current };
    setDragging(true);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const frame = frameRef.current;
    if (!d || d.pointerId !== e.pointerId || !frame) return;
    const rect = frame.getBoundingClientRect();
    // Moving the pointer right drags the image right, i.e. the crop moves left.
    const dx = ((e.clientX - d.startX) / rect.width) * d.start.w;
    const dy = ((e.clientY - d.startY) / rect.height) * d.start.h;
    onChange({
      ...d.start,
      x: clamp(d.start.x - dx, 0, 1 - d.start.w),
      y: clamp(d.start.y - dy, 0, 1 - d.start.h),
    });
  }

  function endDrag(e: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!current) return;
    const step = e.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    onChange({
      ...current,
      x: clamp(current.x + m[0], 0, 1 - current.w),
      y: clamp(current.y + m[1], 0, 1 - current.h),
    });
  }

  return (
    <div>
      <div
        ref={frameRef}
        role="group"
        tabIndex={0}
        aria-label="Feature image crop. Drag, or use the arrow keys, to choose which part is shown."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        className={`relative overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-600 aspect-[7/2] bg-neutral-900 touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#f56772] ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <img
          src={src}
          alt="Feature image"
          draggable={false}
          onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
          style={current ? cropStyle(current) : { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
          className="pointer-events-none"
        />
        {/* Rule-of-thirds guides while dragging. */}
        {dragging && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="border border-white/25" />
            ))}
          </div>
        )}
        <span className="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-sm">
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />
          </svg>
          Drag to reposition
        </span>
        <span className="pointer-events-none absolute top-2 right-2 rounded-full bg-black/55 px-2.5 py-1 text-[12px] text-white/90 backdrop-blur-sm">
          Phones show the middle of this
        </span>
        {children && <div className="absolute bottom-2 right-2 flex gap-2">{children}</div>}
      </div>
      <div className="mt-2 flex items-center gap-3">
        <svg className="w-4 h-4 shrink-0 text-neutral-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path strokeLinecap="round" d="M20 20l-3.5-3.5M8 11h6" />
        </svg>
        <input
          type="range"
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={zoom}
          disabled={!natural}
          onChange={(e) => setZoom(parseFloat(e.target.value))}
          aria-label="Zoom"
          className="flex-1 accent-[#f56772]"
        />
        <svg className="w-5 h-5 shrink-0 text-neutral-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path strokeLinecap="round" d="M20 20l-3.5-3.5M8 11h6M11 8v6" />
        </svg>
        <button
          type="button"
          onClick={() => natural && onChange(centredCrop(natural))}
          disabled={!natural}
          className="shrink-0 rounded-lg px-2 py-1 text-[13px] font-medium text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-700 hover:text-neutral-800 dark:hover:text-neutral-200"
        >
          Reset
        </button>
      </div>
    </div>
  );
}
