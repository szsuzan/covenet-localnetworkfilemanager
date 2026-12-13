const WIDTHS = [240, 480, 960];

export function thumbSrc(path: string, version: number, width = 480) {
  return `/api/thumb?path=${encodeURIComponent(path)}&v=${version}&w=${width}`;
}

export function thumbSrcSet(path: string, version: number) {
  return WIDTHS.map((width) => `${thumbSrc(path, version, width)} ${width}w`).join(", ");
}

/** Add a width parameter to an existing /s/<token>/thumb URL. */
export function sizedThumbSet(src: string) {
  const separator = src.includes("?") ? "&" : "?";
  return WIDTHS.map((width) => `${src}${separator}w=${width} ${width}w`).join(", ");
}
