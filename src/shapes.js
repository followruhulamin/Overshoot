// The basic shapes. A rectangle and an ellipse are plain elements with a background, so everything
// CSS can do works on them. The others are drawn as one path, made to measure: when the shape gets
// another size, the path is made again, and corners and arrow heads keep their form.

export const SHAPES = {
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  line: 'Line',
  arrow: 'Arrow',
  triangle: 'Triangle',
  star: 'Star',
  polygon: 'Polygon',
};

/** Shapes that are only a line, without a surface to fill. */
export const isLine = (kind) => kind === 'line' || kind === 'arrow';
export const isDrawn = (kind) => kind in SHAPES && kind !== 'rectangle' && kind !== 'ellipse';

const short = (value) => Number(value.toFixed(1));

/** Corners on an ellipse as large as the box, starting at the top. */
function around(count, w, h, reach = () => 1) {
  return Array.from({ length: count }, (_, i) => {
    const turn = (i / count) * Math.PI * 2;
    return [w / 2 + (Math.sin(turn) * reach(i) * w) / 2, h / 2 - (Math.cos(turn) * reach(i) * h) / 2];
  });
}

/** Points that fill the whole box, however many there are. A star with five would leave a gap. */
function fitted(points, w, h) {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const [sx, sy] = [w / (Math.max(...xs) - left), h / (Math.max(...ys) - top)];
  return points.map(([x, y]) => [(x - left) * sx, (y - top) * sy]);
}

const closed = (points) => `M${points.map((point) => point.map(short).join(' ')).join('L')}Z`;

/** @param points how many corners, @param depth how deep a star is cut, from 0 to 1 */
export function shapePath(kind, w, h, { points, depth } = {}) {
  const middle = short(h / 2);
  if (kind === 'line') return `M0 ${middle}H${short(w)}`;
  if (kind === 'arrow') {
    const head = short(Math.min(h / 2, w / 2));
    return `M0 ${middle}H${short(w)}M${short(w - head)} ${short(h / 2 - head)}L${short(w)} ${middle}L${short(w - head)} ${short(h / 2 + head)}`;
  }
  if (kind === 'triangle') return closed([[w / 2, 0], [w, h], [0, h]]);
  if (kind === 'star') {
    const tips = Math.min(Math.max(Math.round(points || 5), 3), 60);
    const inner = 1 - Math.min(Math.max(depth ?? 0.55, 0.05), 0.95);
    return closed(fitted(around(tips * 2, w, h, (i) => (i % 2 ? inner : 1)), w, h));
  }
  if (kind === 'polygon') return closed(fitted(around(Math.min(Math.max(Math.round(points || 6), 3), 60), w, h), w, h));
  return '';
}

/** What a shape says about itself in the file: `data-points="8" data-depth="0.3"`. */
export const shapeOptions = (read) => {
  const number = (name) => Number.parseFloat(read(name) ?? '') || undefined;
  return { points: number('data-points'), depth: number('data-depth') };
};
