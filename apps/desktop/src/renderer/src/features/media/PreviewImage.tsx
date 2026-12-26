import { PreviewLightbox, PreviewZoomControls } from "@onepix/dsh-integration/client";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";
import "./preview-image.css";

interface PreviewImageProps {
  src: string;
  alt: string;
  expiresAt: string;
  onError: () => void;
  thumbnail?: boolean;
}

/** Keep a preview grant local to its image. Replacing it dismisses any overlay. */
export function PreviewImage(props: PreviewImageProps) {
  return <ImageView key={props.src} {...props} />;
}

function ImageView({ src, alt, onError, expiresAt, thumbnail }: PreviewImageProps) {
  const { t } = useI18n();
  const image = useRef<HTMLImageElement>(null);
  const [open, setOpen] = useState(false);
  const [inDialog, setInDialog] = useState(false);
  const [zoom, setZoom] = useState<number>();
  const [fit, setFit] = useState(1);
  const close = useCallback(() => setOpen(false), []);
  const label = t("imagePreview.enlarge", { name: alt });

  useLayoutEffect(() => {
    const node = image.current!;
    setInDialog(Boolean(node.closest("dialog")));
    if (thumbnail || zoom !== undefined) return;
    function measure() {
      if (node.naturalWidth && node.clientWidth) setFit(Math.min(1, node.clientWidth / node.naturalWidth));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [thumbnail, zoom]);

  const failed = () => { close(); onError(); };
  const changeZoom = (value: number | undefined) => {
    if (Date.parse(expiresAt) <= Date.now()) { failed(); return; }
    setZoom(value);
  };
  const enlarge = () => {
    if (Date.parse(expiresAt) <= Date.now()) { failed(); return; }
    // A body portal cannot be seen above a native review dialog.
    if (inDialog) setZoom(zoom === undefined ? (fit < 1 ? 1 : 2) : undefined);
    else setOpen(true);
  };
  return <div className="preview-image" data-thumbnail={thumbnail} onErrorCapture={failed}>
    <div className="preview-image-scroll" data-scaled={zoom !== undefined}>
      <button type="button" className="preview-image-open" aria-label={inDialog && zoom !== undefined ? t("imagePreview.fit") + " · " + alt : label}
        aria-haspopup={inDialog ? undefined : "dialog"} onClick={enlarge}>
        <img ref={image} src={src} alt={alt} loading={thumbnail ? "lazy" : "eager"} style={{ zoom: zoom?.toString() }} />
      </button>
    </div>
    {!thumbnail && <PreviewZoomControls className="preview-image-controls" inDialog={inDialog}
      zoom={zoom ?? fit} fit={zoom === undefined} onZoom={changeZoom}
      labels={{ controls: t("imagePreview.controls"), menu: t("imagePreview.menu"), out: t("imagePreview.out"),
        into: t("imagePreview.in"), fit: t("imagePreview.fit"), actual: t("imagePreview.actual") }} />}
    {open && <PreviewLightbox src={src} alt={alt} dialog={label} close={t("agent.images.close")} onClose={close} />}
  </div>;
}
