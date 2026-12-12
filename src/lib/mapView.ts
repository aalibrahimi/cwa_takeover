/**
 * mapView.ts. The arithmetic for a picture of a map with pins drawn over it: which centre and zoom show a
 * set of positions, and where each position falls in the picture. Google's maps use the Web Mercator
 * projection, in which the whole world is a square 256 pixels wide at zoom 0 and doubles with each zoom.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** A centre and zoom, and the size of the picture they are for, in pixels before any scale. */
export interface MapView {
  center: LatLng;
  zoom: number;
  width: number;
  height: number;
}

/**
 * A position as a point on the world square at zoom 0, in pixels.
 * @param p The position.
 */
function world(p: LatLng): { x: number; y: number } {
  const sin = Math.min(0.9999, Math.max(-0.9999, Math.sin((p.lat * Math.PI) / 180)));
  return { x: ((p.lng + 180) / 360) * 256, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 256 };
}

/**
 * The view that shows every position with room to spare: centred on their middle, at the closest whole zoom
 * that keeps them all inside the picture less its padding.
 * @param points The positions. At least one.
 * @param width The picture's width in pixels.
 * @param height The picture's height in pixels.
 * @param pad Room kept clear at each edge, in pixels.
 * @param maxZoom The closest zoom allowed, so one lone pin is not shown from the kerb.
 */
export function fit(points: LatLng[], width: number, height: number, pad = 70, maxZoom = 14): MapView {
  const w = points.map(world);
  const minX = Math.min(...w.map((p) => p.x));
  const maxX = Math.max(...w.map((p) => p.x));
  const minY = Math.min(...w.map((p) => p.y));
  const maxY = Math.max(...w.map((p) => p.y));
  let zoom = maxZoom;
  while (zoom > 3 && ((maxX - minX) * 2 ** zoom > width - 2 * pad || (maxY - minY) * 2 ** zoom > height - 2 * pad)) zoom--;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const n = Math.PI - (2 * Math.PI * cy) / 256;
  return { center: { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng: (cx / 256) * 360 - 180 }, zoom, width, height };
}

/**
 * Where a position falls in the picture, as fractions of its width and height from the top left.
 * @param p The position.
 * @param view The picture's centre, zoom and size.
 */
export function place(p: LatLng, view: MapView): { x: number; y: number } {
  const scale = 2 ** view.zoom;
  const c = world(view.center);
  const q = world(p);
  return { x: ((q.x - c.x) * scale + view.width / 2) / view.width, y: ((q.y - c.y) * scale + view.height / 2) / view.height };
}
