export type Position = { x: number; y: number };
export type Camera = Position & { scale: number };
type Size = { width: number; height: number };
type Point = Position & { id: string; neighbors: string[] };

export function arrangePhotos(points: Point[], { width, height }: Size) {
  const markerSize = Math.max(24, Math.min(52, Math.sqrt(width * height / Math.max(1, points.length)) * .72));
  const pad = markerSize / 2 + 6;
  const pixels = Math.max(0, Math.min(width, height) - 2 * pad);
  const positions = new Map(points.map(({ id, x, y }) => [id, { x: width / 2 + (x - .5) * pixels, y: height / 2 + (y - .5) * pixels }]));
  return { positions, markerSize };
}

export function zoomCamera(camera: Camera, factor: number, origin: Position): Camera {
  const scale = Math.max(1, Math.min(8, camera.scale * factor));
  const ratio = scale / camera.scale;
  return { scale, x: origin.x - (origin.x - camera.x) * ratio, y: origin.y - (origin.y - camera.y) * ratio };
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
