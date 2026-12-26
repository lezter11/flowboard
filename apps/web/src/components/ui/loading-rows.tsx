/** Grey outlines of a list while it loads. Screen readers hear the label; the outlines are decoration. */
export function LoadingRows({ label, rows = 4, title = false }: { label: string; rows?: number; title?: boolean }) {
  return (
    <>
      <p className="sr-only" role="status">{label}</p>
      <div className="list-loading loading-block" aria-hidden="true">
        {title && <i className="bone is-title" />}
        {Array.from({ length: rows }, (_, at) => <div key={at} className="list-loading-row"><i className="bone" /><i className="bone is-half" /><i className="bone" /></div>)}
      </div>
    </>
  );
}
