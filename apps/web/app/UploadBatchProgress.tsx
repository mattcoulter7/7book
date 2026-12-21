import type { BatchProgress } from "@7book/domain/upload-review";
import "./upload-progress.css";

const number = new Intl.NumberFormat("en-AU");
const amount = (value: number, currency: string) => currency === "credits" ? `${number.format(Math.ceil(value))} credits`
  : new Intl.NumberFormat("en-AU", { style: "currency", currency, currencyDisplay: "code", maximumFractionDigits: value > 0 && value < 1 ? 4 : 2 }).format(value);
function duration(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  return seconds < 60 ? "Less than a minute remaining" : seconds < 3600 ? `About ${Math.ceil(seconds / 60)} min remaining`
    : `About ${Math.floor(seconds / 3600)} h ${Math.ceil(seconds % 3600 / 60)} min remaining`;
}
function humanBytes(bytes: number) {
  if (bytes < 1024) return `${number.format(bytes)} B`;
  if (bytes < 1024 ** 2) return `${number.format(Math.round(bytes / 1024))} KB`;
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function UploadBatchProgress({ progress, pending = 0, detail = false, approval = false }: { progress?: BatchProgress; pending?: number; detail?: boolean; approval?: boolean }) {
  if (!progress) return null;
  const activeFiles = progress.files.filter((file) => file.state === "pending");
  const transfer = activeFiles.length > 0;
  const totalBytes = progress.files.every((file) => file.bytes !== null) ? progress.files.reduce((sum, file) => sum + (file.bytes ?? 0), 0) : null;
  const received = progress.files.reduce((sum, file) => sum + file.transferred, 0);
  const started = activeFiles.find((file) => file.started && file.transferred > 0);
  const transferEta = started?.started && started.bytes && started.transferred > 0 && received && totalBytes
    ? duration(Math.ceil((Date.now() - new Date(started.started).getTime()) / 1000 / started.transferred * Math.max(0, totalBytes - received))) : null;
  const scan = progress.scan;
  const processing = progress.processing;
  return <div className="upload-progress">
    {progress.files.length > 0 && transfer && <div>
      <div className="upload-progress-line"><strong>{started ? "Transferring from Google Drive" : "Waiting to transfer"}</strong>
        <small>{progress.files.filter((file) => file.state === "done").length} of {progress.files.length} {progress.files.length === 1 ? "file" : "files"}</small></div>
      {totalBytes !== null && <progress aria-label="Drive transfer progress" value={Math.min(totalBytes, received)} max={totalBytes || 1} />}
      {totalBytes !== null && <small>{humanBytes(received)} of {humanBytes(totalBytes)}{transferEta ? " · " + transferEta : ""}</small>}
    </div>}
    {detail && progress.files.length > 1 && <details className="upload-file-list"><summary>Selected files ({progress.files.length})</summary>
      <ul>{progress.files.map((file,index) => <li key={index}><span>{file.name}</span><small>{file.state === "done" ? "Transferred" : file.state === "failed" ? "Transfer failed" : file.started ? "Transferring" : "Waiting"}</small></li>)}</ul>
    </details>}
    {scan && (scan.active || pending > 0) && <div>
      <div className="upload-progress-line"><strong>{scan.active ? "Checking photos" : approval ? "Ready for approval" : "Ready to review"}</strong>
        <small>{number.format(scan.checked)} of {number.format(scan.total)} photos</small></div>
      <progress aria-label="Photo estimate progress" value={Math.min(scan.checked,scan.total)} max={scan.total || 1} />
      <small>{number.format(scan.fresh)} new photos found{duration(scan.eta) ? " · " + duration(scan.eta) : ""}</small>
      {!approval && scan.currency && scan.current !== null && <p className="upload-cost-line">
        <span>Estimate so far <strong>{amount(scan.current,scan.currency)}</strong></span>
        {scan.expected !== null && scan.active && <span>Expected total <strong>{amount(scan.expected,scan.currency)}</strong></span>}
      </p>}
      {scan.active && scan.expected !== null && <small>Based on the photos checked so far.</small>}
    </div>}
    {processing && (processing.active || processing.done > 0 || processing.failed > 0) && <div>
      <div className="upload-progress-line"><strong>{processing.active ? "Processing photos" : processing.failed ? "Some photos could not finish" : "Processing finished"}</strong>
        <small>{number.format(processing.done)} of {number.format(processing.total)} photos</small></div>
      <progress aria-label="Photo processing progress" value={Math.min(processing.done,processing.total)} max={processing.total || 1} />
      {processing.failed > 0 && <small>{number.format(processing.failed)} photos could not finish</small>}
      {duration(processing.eta) && <small>{duration(processing.eta)}</small>}
      {processing.costs.map((cost) => <p className="upload-cost-line" key={cost.currency}>
        <span>Cost so far <strong>{amount(cost.current,cost.currency)}</strong></span>
        {cost.expected !== null && processing.active && <span>Expected total <strong>{amount(cost.expected,cost.currency)}</strong></span>}
      </p>)}
    </div>}
  </div>;
}
