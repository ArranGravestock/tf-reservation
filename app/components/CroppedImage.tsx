import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { ImageCrop } from "~/lib/eventExtras";

/**
 * Height of the feature-image frame, shared by the featured card on the events
 * list (as a minimum — its text can make it taller) and the top of the event
 * page, so the image is the same size in both.
 */
export const FEATURE_FRAME_HEIGHT = "h-[340px] md:h-[280px]";
export const FEATURE_FRAME_MIN_HEIGHT = "min-h-[340px] md:min-h-[280px]";

/**
 * Inline style that shows exactly `crop` of an image inside a container with
 * the same aspect ratio as the crop (used by the cropper's own preview).
 */
export function cropStyle(crop: ImageCrop): CSSProperties {
  return {
    position: "absolute",
    maxWidth: "none",
    width: `${100 / crop.w}%`,
    height: "auto",
    left: `${(-crop.x / crop.w) * 100}%`,
    top: `${(-crop.y / crop.h) * 100}%`,
  };
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * Position an image so the crop area fills a box of any shape: scale it until
 * the crop covers the box, centre on the crop, and never show past the image's
 * edges. When the box has the crop's shape this shows exactly the crop.
 */
function coverCrop(
  crop: ImageCrop,
  natural: { width: number; height: number },
  box: { width: number; height: number }
): CSSProperties {
  const scale = Math.max(
    box.width / (crop.w * natural.width),
    box.height / (crop.h * natural.height),
    box.width / natural.width,
    box.height / natural.height
  );
  const w = natural.width * scale;
  const h = natural.height * scale;
  const cx = (crop.x + crop.w / 2) * w;
  const cy = (crop.y + crop.h / 2) * h;
  return {
    position: "absolute",
    maxWidth: "none",
    width: w,
    height: h,
    left: clamp(box.width / 2 - cx, box.width - w, 0),
    top: clamp(box.height / 2 - cy, box.height - h, 0),
  };
}

type Props = {
  src: string;
  crop: ImageCrop | null;
  /** Classes for the <img> (e.g. filters, transitions). */
  className?: string;
  loading?: "lazy" | "eager";
};

/**
 * An event feature image filling its parent (which must be `relative`),
 * showing the admin's chosen crop whatever the parent's shape.
 */
export function CroppedImage({ src, crop, className = "", loading }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Until the image and box are measured (and during server rendering), fall
  // back to CSS cover centred on the crop — close to the final result.
  const style: CSSProperties =
    crop && natural && box
      ? coverCrop(crop, natural, box)
      : {
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          objectPosition: crop ? `${(crop.x + crop.w / 2) * 100}% ${(crop.y + crop.h / 2) * 100}%` : "50% 50%",
        };

  return (
    <div ref={boxRef} className="absolute inset-0 overflow-hidden">
      <img
        src={src}
        alt=""
        loading={loading}
        draggable={false}
        onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        ref={(img) => {
          // Cached images can finish loading before React attaches onLoad.
          if (img?.complete && img.naturalWidth && !natural) {
            setNatural({ width: img.naturalWidth, height: img.naturalHeight });
          }
        }}
        style={style}
        className={className}
      />
    </div>
  );
}
