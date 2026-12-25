type Release = {
  id: string;
  title: string;
  date?: { iso: string; label: string };
  features: ReadonlyArray<{ title: string; instructions: string }>;
};

// Ship entries with the features they describe. Add the actual rollout date
// when publishing a release and keep the newest group first.
const releases: readonly Release[] = [
  {
    id: 'card-workflow',
    title: 'Card workflow improvements',
    features: [
      {
        title: 'Mark as duplicate',
        instructions: 'As an Owner or Project Manager with board access, open the card, choose Mark as duplicate, and select the original on the same board. Open Duplicates from the board toolbar to find the card again or reopen it. Its comments and attachments stay with it.',
      },
      {
        title: 'Personal saved views',
        instructions: 'Set your board filters, open Saved views, and name the view. Pick that name later to restore the filters. Views are saved in this browser.',
      },
      {
        title: 'Assign people when adding a card',
        instructions: 'Choose Add card, enter a title and priority, then select any eligible teammates under Assignees. The new card appears at the top of its destination column.',
      },
    ],
  },
  {
    id: 'board-management',
    title: 'Board management',
    date: { iso: '2026-11-21', label: '21 November 2026' },
    features: [
      {
        title: 'Up to ten active boards per project',
        instructions: 'Open your project and choose New board. Use Boards in the toolbar to switch between boards or select several to see them together.',
      },
      {
        title: 'Smoother board switching',
        instructions: 'Close a card or switch boards after saving. Flowboard asks you to keep a draft when there are unfinished edits.',
      },
    ],
  },
  {
    id: 'collaboration',
    title: 'Card and team collaboration',
    features: [
      {
        title: 'Document links on cards',
        instructions: 'Open a card, choose Add link in Documents, then enter a Google Drive link and save the card. Teammates need access to the file in Google Drive.',
      },
      {
        title: 'Create cards from Claude',
        instructions: 'Open Settings → Connections and follow the steps to connect Claude. In Claude, name the target board and column and give the card a title. Add a priority, due date, or description when needed. Claude cannot assign people yet: open the card in Flowboard to choose an assignee.',
      },
      {
        title: 'Images, comments, and activity',
        instructions: 'Open a card to attach a screenshot with Choose images, post a comment, or mention a teammate with @. Open Activity to see the card’s history.',
      },
      {
        title: 'Import cards from Excel',
        instructions: 'As an Owner or Project Manager, open Import, download the Excel template, and fill in the Cards sheet. Upload it, review the preview, then confirm the import.',
      },
      {
        title: 'Restore a deleted card',
        instructions: 'As an Owner or Project Manager, open Trash and restore the card within 24 hours of deletion.',
      },
    ],
  },
];

export function ReleaseNotesPanel() {
  return (
    <section className="panel" id="panel-releases" role="tabpanel" aria-labelledby="tab-releases">
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2 className="panel-title">What’s new</h2>
          <p className="panel-sub">Recent Flowboard updates and how to use them.</p>
        </div>
      </header>
      <div className="panel-body release-notes">
        {releases.map((release) => (
          <article key={release.id} className="release-notes-entry" aria-labelledby={`release-${release.id}`}>
            <div className="release-notes-heading">
              <h3 id={`release-${release.id}`}>{release.title}</h3>
              {release.date && <time dateTime={release.date.iso}>{release.date.label}</time>}
            </div>
            <ul className="release-notes-features">
              {release.features.map((feature) => (
                <li key={feature.title}>
                  <h4>{feature.title}</h4>
                  <p>{feature.instructions}</p>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}
