/**
 * Executive skeletons (2026-12-02): the space's own shapes in grey, so the
 * page does not jump when the figures land. A headline and four big numbers,
 * then cards the size of the ones that follow.
 */
function Hello() {
  return (
    <section className="hrx-hello ex-hello" aria-hidden="true">
      <div><div className="ex-skel" style={{ width: 420, maxWidth: "70vw", height: 44 }} /><div className="ex-skel" style={{ width: 260, height: 16, marginTop: 12 }} /></div>
      <div className="hrx-heads">{[0, 1, 2, 3].map((i) => <div key={i}><div className="ex-skel" style={{ width: 120, height: 52 }} /><div className="ex-skel" style={{ width: 70, height: 12, marginTop: 8 }} /></div>)}</div>
    </section>
  );
}

/** A tab still loading: the headline row, then cards. `map` lays out the markets view. */
export function ExecPaneSkeleton({ kind, label }: { kind: "map" | "ratios"; label: string }) {
  return (
    <div aria-busy="true" aria-label={label}>
      <Hello />
      {kind === "map" ? (
        <div className="ex-grid3"><div className="ex-skel card tall" /><div className="ex-skel card tall dark" /><div className="ex-skel card tall" /></div>
      ) : (
        <>
          <div className="ex-skel card dark" style={{ height: 150, marginBottom: 14 }} />
          <div className="ex-grid2r">{[0, 1, 2, 3].map((i) => <div key={i} className="ex-skel card" style={{ height: 230 }} />)}</div>
        </>
      )}
    </div>
  );
}

/** The body of a tab while new figures load: headline, four cards, a wide one. */
export function ExecMainSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <Hello />
      <div className="ex-grid4">
        <div className="ex-skel card dark" /><div className="ex-skel card" /><div className="ex-skel card" /><div className="ex-skel card" />
      </div>
      <div className="ex-split"><div className="ex-skel card" style={{ height: 300 }} /><div className="ex-skel card" style={{ height: 300 }} /></div>
    </div>
  );
}

/** The whole page, before the first figures: header, headline, four cards and a wide one. */
export function ExecPageSkeleton() {
  return (
    <div className="hrx-shell exc" aria-busy="true" aria-label="Loading the Executive dashboard">
      <header className="hrx-top noprint" aria-hidden="true">
        <span className="hrx-brand"><span className="hrx-mark">M</span><span className="hrx-brand-hr">Executive</span></span>
        <div className="ex-skel" style={{ width: 560, maxWidth: "52vw", height: 48, borderRadius: 999 }} />
      </header>
      <main className="hrx-main"><ExecMainSkeleton /></main>
    </div>
  );
}
