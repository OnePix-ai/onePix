import { getClient } from "./modules.js";

export function PreviewLightbox({ src, alt, dialog, close, onClose }: {
  src: string;
  alt: string;
  dialog: string;
  close: string;
  onClose: () => void;
}) {
  const { ImageLightbox } = getClient().primitives;
  return <ImageLightbox src={src} alt={alt} labels={{ dialog, close }} onClose={onClose} />;
}

const alwaysVisible = () => {};

export function PreviewZoomControls({ zoom, fit, onZoom, labels, inDialog, className }: {
  zoom: number;
  fit: boolean;
  onZoom: (value: number | undefined) => void;
  labels: { controls: string; menu: string; out: string; into: string; fit: string; actual: string };
  inDialog: boolean;
  className: string;
}) {
  const { ZoomControls, Button } = getClient().primitives;
  const value = (percent: number) => Math.round(percent) + "%";
  // The DSH preset menu portals to document.body, which is inert behind a
  // native modal. Keep its actions in the existing review's focus scope.
  if (inDialog) return <div className={className} role="toolbar" aria-label={labels.controls}>
    <Button type="button" size="sm" aria-label={labels.out} disabled={zoom <= .25}
      onClick={() => onZoom((Math.ceil(zoom * 4) - 1) / 4)}>−</Button>
    <Button type="button" size="sm" aria-label={labels.actual} title={labels.actual} onClick={() => onZoom(1)}>
      {value(zoom * 100)}
    </Button>
    <Button type="button" size="sm" aria-label={labels.into} disabled={zoom >= 4}
      onClick={() => onZoom((Math.floor(zoom * 4) + 1) / 4)}>+</Button>
    <Button type="button" size="sm" disabled={fit} onClick={() => onZoom(undefined)}>{labels.fit}</Button>
  </div>;
  return <ZoomControls zoom={zoom} visible className={className} labels={{ ...labels, value }}
    fit={{ label: labels.fit, selected: fit, onSelect: () => onZoom(undefined) }}
    onZoom={onZoom} onActiveChange={alwaysVisible} />;
}
