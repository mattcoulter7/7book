export function PhotoScore({ score }: { score?: number | null }) {
  if (score == null) return null;
  return <span className="tile-badge tile-score" role="img" aria-label={`Assessment ${score} out of 100`} title={`Assessment ${score}/100`}>{score}</span>;
}
