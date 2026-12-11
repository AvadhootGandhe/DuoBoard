export function LandingIllustration() {
  return (
    <div className="hero-art" aria-label="Illustration of two people sketching on a shared board">
      <div className="art-glow" />
      <div className="floating-note note-top"><span className="note-spark">✳</span> brainstorm</div>
      <div className="floating-note note-bottom"><span className="note-check">✓</span> that's it!</div>
      <div className="art-board">
        <div className="art-board-top"><span /><span /><span /><i>duoboard / untitled</i></div>
        <div className="art-canvas">
          <svg viewBox="0 0 460 310" role="presentation">
            <path d="M79 159c20-43 71-55 104-31 34 25 31 71-4 93-31 20-67 13-84-5" fill="none" stroke="#3479ec" strokeWidth="5" strokeLinecap="round" />
            <path d="M145 138c15 6 23 19 23 33" fill="none" stroke="#3479ec" strokeWidth="5" strokeLinecap="round" />
            <path d="M264 83h95v66h-95z" fill="none" stroke="#f0a52b" strokeWidth="5" strokeLinejoin="round" />
            <path d="M278 105h68m-68 17h45" stroke="#f0a52b" strokeWidth="4" strokeLinecap="round" />
            <path d="M191 172c19-20 38-20 56 0m-56 0c19 20 38 20 56 0" fill="none" stroke="#24a17b" strokeWidth="5" strokeLinecap="round" />
            <path d="M305 194c21-19 42-19 63 0 21 19 42 19 63 0" fill="none" stroke="#d86666" strokeWidth="5" strokeLinecap="round" />
            <path d="M68 231h73m-49-15 17 15-17 15" fill="none" stroke="#9558d4" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="358" cy="249" r="7" fill="#f0a52b" /><circle cx="383" cy="249" r="7" fill="#24a17b" /><circle cx="408" cy="249" r="7" fill="#3676e8" />
          </svg>
          <div className="cursor-tag cursor-blue"><span /> Alex</div>
          <div className="cursor-tag cursor-green"><span /> You</div>
        </div>
      </div>
      <div className="avatar-stack" aria-hidden="true"><span>A</span><span>J</span><span>+</span><small>better, together</small></div>
      <span className="art-star star-one" aria-hidden="true">✳</span>
      <span className="art-star star-two" aria-hidden="true">✦</span>
    </div>
  );
}
