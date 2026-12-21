import { suggestionGuide } from "./suggestion-guide";

function Flow({ label, steps }: { label: string; steps: string[] }) {
  return <ol className="guide-flow" aria-label={label}>{steps.map((step) => <li key={step}>{step}</li>)}</ol>;
}

export function HowItWorks() {
  return <div className="workflow-guide">
    <p>Add your photos, approve processing when needed and 7book prepares your book. You can change the photo choices, captions and layout, then download your finished pages.</p>

    <section aria-labelledby="grouping">
      <h2 id="grouping">How photos become memories</h2>
      <Flow label="Photo grouping" steps={["Add photos", "Find dates and places", "Prepare each visit", "Make your book"]} />
      <p>After approval, 7book reads capture details and looks for place clues. Photos at the same place on the same local capture day form a memory, including a return later that day. Photos with an uncertain place or day remain in Photos. You can add supported exported location or calendar context with consent.</p>
      <details><summary>Older books</summary><p>Earlier books group related photos into memories and trips. A trip can span more than one day and include distinct stops. Their existing trips and review controls remain available.</p></details>
    </section>

    <section aria-labelledby="picks">
      <h2 id="picks">How 7book picks photos</h2>
      <Flow label="Photo selection" steps={["Assess each photo", "Stack near-duplicates", "Choose a varied set"]} />
      <p>Image analysis looks at impact, framing, light, clarity and timing. 7book groups near-duplicates into stacks and balances the individual scores with variety across scenes and people. It suggests up to your book’s pick limit for each memory. You can keep a photo in the set by pinning it.</p>
    </section>

    <section aria-labelledby="suggestions">
      <h2 id="suggestions">How suggestions work</h2>
      <p>When a useful place clue could add a visit to your book, you may see a suggestion near the proof. You can use it, choose another place or skip it. You can always open an unplaced photo and add a place or date.</p>
      <details><summary>Suggestions in older books</summary><p>Open Action required to see proposed changes and their supporting details.</p><table className="guide-suggestions">
        <thead><tr><th scope="col">Suggestion</th><th scope="col">How it works</th></tr></thead>
        <tbody>{Object.entries(suggestionGuide).map(([type, { label, description }]) =>
          <tr key={type} id={`suggestion-${type}`}><th scope="row">{label}</th><td>{description}</td></tr>)}</tbody>
      </table></details>
    </section>

    <section aria-labelledby="updates">
      <h2 id="updates">What changes when you correct a photo</h2>
      <Flow label="After a correction" steps={["Save the correction", "Update the visit", "Refresh the book"]} />
      <p>Changing a place keeps the capture day. Choose whether the correction applies to your library or the current book. The related memories and automatic photo choices update while intentional picks and captions are protected. You can follow background work in Activity.</p>
    </section>
  </div>;
}
