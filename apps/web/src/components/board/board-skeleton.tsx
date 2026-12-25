/** Columns and cards in outline while a board loads. They fade in after 150 ms (.loading-block), so a quick board never flashes them. */
const COLUMNS = [3, 2, 4, 2, 3];

export function BoardSkeleton() {
  return (
    <>
      <p role="status" className="sr-only">Loading board…</p>
      <div className="board-loading loading-block" aria-hidden="true">
        <div className="board-loading-head"><i className="bone" /><i className="bone" /><i className="bone" /></div>
        <div className="board-loading-columns">
          {COLUMNS.map((cards, column) => (
            <div key={column} className="board-loading-column">
              <i className="bone is-half" />
              {Array.from({ length: cards }, (_, card) => <div key={card} className="board-loading-card"><i className="bone is-short" /><i className="bone" /><i className="bone is-half" /></div>)}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
