/** Fullscreen owns the current media node. Native resize must not move its
 * workspace parent between the sidebar and drawer until fullscreen ends. */
export function observeWorkspaceViewport(onChange: (width: number) => void): () => void {
  const update = () => {
    if (!document.fullscreenElement && window.innerWidth > 0) onChange(window.innerWidth);
  };
  window.addEventListener("resize", update);
  document.addEventListener("fullscreenchange", update);
  return () => {
    window.removeEventListener("resize", update);
    document.removeEventListener("fullscreenchange", update);
  };
}
