// The pink mark. The same code draws it on screen and in the saved pictures, so the agent sees
// exactly what the reviewer saw.

export const PINK = '#ff3d8b';

/**
 * @param shape a point { x, y } or a box { x, y, w, h }, in video pixels
 * @param scale canvas pixels per video pixel
 * @param unit size of the lines and the number, in canvas pixels
 * @param width, height of the picture, when that is not the whole canvas
 */
export function drawMark(context, shape, number, { scale, unit, faint = false, width = context.canvas.width, height = context.canvas.height }) {
  const [x, y, w, h] = [shape.x, shape.y, shape.w ?? 0, shape.h ?? 0].map((value) => value * scale);
  const outline = new Path2D();
  const ring = 22 * unit;
  if (shape.w) outline.roundRect(x, y, w, h, 3 * unit);
  else outline.arc(x, y, ring, 0, Math.PI * 2);

  context.save();
  context.globalAlpha = faint ? 0.75 : 1;
  // Dark, light, then pink: visible on any picture, also on one that is pink itself.
  for (const [colour, size] of [['rgb(0 0 0 / 0.5)', 7], ['#fff', 5.5], [PINK, 3]]) {
    context.strokeStyle = colour;
    context.lineWidth = size * unit;
    context.stroke(outline);
  }

  // The number sits beside the thing, never on top of it, and stays inside the picture.
  const radius = 11 * unit;
  const side = ring * 0.75 + radius * 0.6;
  const spot = shape.w ? { x, y } : { x: x + (x + side + radius > width ? -side : side), y: y + (y - side - radius < 0 ? side : -side) };
  const inside = (value, limit) => Math.min(Math.max(value, radius + unit * 2), limit - radius - unit * 2);
  const [cx, cy] = [inside(spot.x, width), inside(spot.y, height)];
  const badge = new Path2D();
  badge.arc(cx, cy, radius, 0, Math.PI * 2);
  context.fillStyle = PINK;
  context.strokeStyle = '#fff';
  context.lineWidth = 2.5 * unit;
  context.stroke(badge);
  context.fill(badge);
  context.fillStyle = '#1a0009';
  context.font = `700 ${(number > 99 ? 9.5 : 13) * unit}px system-ui`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(number, cx, cy + unit * 0.4);
  context.restore();
}
