export function HowItWorks() {
  return <div className="workflow-guide">
    <p>Add your photos, approve processing when needed and 7book prepares your book. You can change the photo choices, captions and layout, then download your finished pages.</p>
    <section aria-labelledby="editing">
      <h2 id="editing">Make the book yours</h2>
      <p>Tap a photo on the proof to choose another photo from that visit or adjust its crop. Use Memories to add a note, change a visit's name or organise its photos. You can find every photo in Photos, including those left out of the pages.</p>
      <p>When you're happy with the proof, export the book and open the finished PDF. If you want to make another book, use photos from All photos without processing them again.</p>
    </section>
    <details>
      <summary>How photos become memories</summary>
      <p>After approval, 7book reads capture details and looks for place clues. Photos at the same place on the same local capture day form a memory, including a return later that day. Photos with an uncertain place or day remain in Photos. You can add supported exported location or calendar context with consent.</p>
    </details>
    <details>
      <summary>How 7book picks photos</summary>
      <p>Image analysis looks at impact, framing, light, clarity and timing. 7book groups near-duplicates into stacks and balances the individual scores with variety across scenes and people. It suggests up to your book’s pick limit for each memory. You can keep a photo in the set by pinning it.</p>
    </details>
    <details>
      <summary>How suggestions work</summary>
      <p>When a useful place clue could add a visit to your book, you may see a suggestion near the proof. You can use it, choose another place or skip it. You can always open an unplaced photo and add a place or date.</p>
    </details>
    <details>
      <summary>What changes when you correct a photo</summary>
      <p>Changing a place keeps the capture day. Choose whether the correction applies to your library or the current book. The related memories and automatic photo choices update while intentional picks and captions are protected. You can follow background work in Activity.</p>
    </details>
  </div>;
}
