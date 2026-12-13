export type Position = { x: number; y: number };
type Size = { width: number; height: number };
type Point = Position & { id: string; neighbors: string[] };

export function arrangePhotos(points: Point[], { width, height }: Size) {
  const markerSize = Math.max(24, Math.min(52, Math.sqrt(width * height / Math.max(1, points.length)) * .72));
  const pad = markerSize / 2 + 6;
  const right = Math.max(pad, width - pad);
  const bottom = Math.max(pad, height - pad);
  const anchors = new Map(points.map(({ id, x, y }) => [id, { x: pad + x * (right - pad), y: pad + y * (bottom - pad) }]));
  if (!width || !height) return { anchors, positions: anchors, markerSize };
  const particles = points.map(({ id }) => ({ id, ...anchors.get(id)! }));
  const gap = markerSize + 4;
  const gapSquared = gap ** 2;

  // Let nearby photos push apart while a light spring keeps them near the similarity projection.
  for (let pass = 0; pass < 24; pass++) {
    for (let i = 0; i < particles.length; i++) {
      const first = particles[i];
      for (let j = i + 1; j < particles.length; j++) {
        const second = particles[j];
        let x = second.x - first.x;
        let y = second.y - first.y;
        if (Math.abs(x) >= gap || Math.abs(y) >= gap) continue;
        if (x === 0 && y === 0) { x = (i + j) % 2 ? 1 : -1; y = 1; }
        const distanceSquared = x * x + y * y;
        if (distanceSquared >= gapSquared) continue;
        const distance = Math.sqrt(distanceSquared);
        const push = (gap - distance) * .24 / distance;
        first.x -= x * push;
        first.y -= y * push;
        second.x += x * push;
        second.y += y * push;
      }
    }
    for (const particle of particles) {
      const target = anchors.get(particle.id)!;
      particle.x = Math.max(pad, Math.min(right, particle.x + (target.x - particle.x) * .10));
      particle.y = Math.max(pad, Math.min(bottom, particle.y + (target.y - particle.y) * .10));
    }
  }
  return { anchors, positions: new Map(particles.map(({ id, x, y }) => [id, { x, y }])), markerSize };
}

export function makeRoomForPhoto(layout: ReturnType<typeof arrangePhotos>, { width, height }: Size, active?: string) {
  const focus = active ? layout.positions.get(active) : undefined;
  if (!focus) return layout;
  const pad = layout.markerSize / 2 + 6;
  const gap = layout.markerSize + 12;
  const positions = new Map(layout.positions);
  for (const [id, position] of positions) {
    const x = position.x - focus.x;
    const y = position.y - focus.y;
    const distance = Math.hypot(x, y);
    if (distance === 0 || distance >= gap) continue;
    const push = (gap - distance) * .48 / distance;
    positions.set(id, { x: Math.max(pad, Math.min(width - pad, position.x + x * push)),
      y: Math.max(pad, Math.min(height - pad, position.y + y * push)) });
  }
  return { ...layout, positions };
}

export function drawConnections(context: CanvasRenderingContext2D, points: Point[], positions: Map<string, Position>, { width, height }: Size) {
  context.clearRect(0, 0, width, height);
  context.strokeStyle = "rgba(58, 45, 88, .28)";
  context.lineWidth = 1;
  context.beginPath();
  for (const point of points) {
    const start = positions.get(point.id);
    if (!start) continue;
    for (const neighbor of point.neighbors ?? []) {
      const end = positions.get(neighbor);
      if (!end) continue;
      context.moveTo(start.x, start.y);
      context.lineTo(end.x, end.y);
    }
  }
  context.stroke();
}
