import { suggestionGuide } from "./suggestion-guide";

function Flow({ label, steps }: { label: string; steps: string[] }) {
  return <ol className="guide-flow" aria-label={label}>{steps.map((step) => <li key={step}>{step}</li>)}</ol>;
}

export function HowItWorks() {
  return <div className="workflow-guide">
    <p>7book uses the details recorded with your photos and clues from the images to group them, suggest book picks and surface details worth checking.</p>

    <section aria-labelledby="grouping">
      <h2 id="grouping">How photos become memories and trips</h2>
      <Flow label="Photo grouping" steps={["Add photos", "Read dates and pins", "Group related photos", "Link nearby memories into trips"]} />
      <p>After processing is approved, 7book reads dates and coordinates from photo files and supported sidecars, makes previews, and compares how the photos look. A memory usually starts with one occasion. Capture time, distance and visual similarity help decide which photos belong together. Uncertain photos can stay in Unsorted.</p>
      <p>A trip brings together memories close in time and, where locations are known, within the same area. A trip can span more than one day and include several distinct stops.</p>
    </section>

    <section aria-labelledby="picks">
      <h2 id="picks">How 7book picks photos</h2>
      <Flow label="Photo selection" steps={["Assess each photo", "Stack near-duplicates", "Choose a varied set"]} />
      <p>Image analysis looks at impact, framing, light, clarity and timing. 7book groups near-duplicates into stacks and balances the individual scores with variety across scenes and people. It suggests up to your book’s pick limit for each memory. You can keep a photo in the set by pinning it.</p>
    </section>

    <section aria-labelledby="suggestions">
      <h2 id="suggestions">How suggestions work</h2>
      <p>Open Action required to see the proposed change and what supports it. You can review suggestions yourself or enable the automatic types you want. A disagreement about the place goes to you for review.</p>
      <table className="guide-suggestions">
        <thead><tr><th scope="col">Suggestion</th><th scope="col">How it works</th></tr></thead>
        <tbody>{Object.entries(suggestionGuide).map(([type, { label, description }]) =>
          <tr key={type} id={`suggestion-${type}`}><th scope="row">{label}</th><td>{description}</td></tr>)}</tbody>
      </table>
    </section>

    <section aria-labelledby="updates">
      <h2 id="updates">What changes when you correct a photo</h2>
      <Flow label="After a correction" steps={["Save the correction", "Recheck group and trip fit", "Update eligible picks and captions"]} />
      <p>A saved date or place gives 7book better evidence for grouping. It checks which memory the photo fits, updates automatic groups where appropriate, and refreshes their picks. Reviewed memberships and pinned picks are protected. Saved place names also feed memory and book captions. You can follow background work in Activity.</p>
    </section>
  </div>;
}
