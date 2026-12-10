type Point = { x: number; y: number };
export type Curl = { direction: -1 | 1; progress: number; pull: number; width: number; height: number };

function projectStrip([a, b, c, d]: [Point, Point, Point, Point], width: number, height: number) {
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
  const determinant = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(determinant) < .1) return;
  const g = (dx3 * dy2 - dx2 * dy3) / determinant;
  const h = (dx1 * dy3 - dx3 * dy1) / determinant;
  return `matrix3d(${(b.x - a.x + g * b.x) / width},${(b.y - a.y + g * b.y) / width},0,${g / width},
    ${(d.x - a.x + h * d.x) / height},${(d.y - a.y + h * d.y) / height},0,${h / height},0,0,1,0,${a.x},${a.y},0,1)`;
}

export function curlStrips({ direction, progress, pull, width, height }: Curl, count: number) {
  const bend = Math.sin(Math.PI * progress) * 1.65;
  const base = Math.PI * progress - bend / 2;
  const twist = pull / height * Math.sin(Math.PI * progress) * .55;
  function vertex(u: number, v: number) {
    const end = base + u * bend;
    const reach = bend > .0001 ? (Math.sin(end) - Math.sin(base)) / bend : u * Math.cos(base);
    const depth = bend > .0001 ? (Math.cos(base) - Math.cos(end)) / bend : u * Math.sin(base);
    const perspective = 1 + depth * .12;
    return { x: direction * reach * width * perspective * (1 + twist * (v - .5)),
      y: height * (.5 + (v - .5) * perspective) + pull * u * u };
  }
  return Array.from({ length: count }, (_, index) => {
    const leading = direction === 1 ? index / count : 1 - index / count;
    const trailing = leading + direction / count;
    const corners: [Point, Point, Point, Point] = [vertex(leading, 0), vertex(trailing, 0), vertex(trailing, 1), vertex(leading, 1)];
    const back = (corners[1].x + corners[2].x) < (corners[0].x + corners[3].x);
    const angle = base + bend * (leading + trailing) / 2;
    return { transform: projectStrip(corners, width / count, height), back,
      shade: Math.sin(angle) * .25, depth: Math.sin(angle) * (leading + trailing) / 2, index };
  });
}
