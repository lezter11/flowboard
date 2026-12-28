import { takeTour, type TourId } from '@/lib/tours';

type Release = {
  // The walkthrough entry has no short tour, so it starts the walkthrough instead.
  id: Exclude<TourId, 'welcome'> | 'sidebar-and-walkthrough';
  title: string;
  date?: { iso: string; label: string };
  features: ReadonlyArray<{ title: string; instructions: string }>;
};

// Ship entries with the features they describe. Add the actual rollout date
// when publishing a release and keep the newest group first.
const releases: readonly Release[] = [
  {
    id: 'sidebar-and-walkthrough',
    title: 'Easier sidebar and a hands-on walkthrough',
    features: [
      {
        title: 'Practise with a sample project',
        instructions: 'Choose your name at the bottom of the sidebar, then Start walkthrough. You build a sample project one step at a time, and can delete it at the end.',
      },
      {
        title: 'Open any project from the sidebar',
        instructions: 'Choose a project name to open its board, or the arrow beside it to see its boards. Opening one project closes the others, and the sidebar scrolls as one.',
      },
      {
        title: 'Pin your boards',
        instructions: 'Choose the pin beside a board, or Pin board in Board options. Up to five pinned boards stay above Projects. Only you see your pins.',
      },
      {
        title: 'Clearer project list',
        instructions: 'The open project’s name stays in view as you scroll. All, beside Projects, opens the full list, and creating a board shows which project it goes into.',
      },
    ],
  },
  {
    id: 'plan-and-link',
    title: 'Calendar, checklists and links to your tools',
    features: [
      {
        title: 'Calendar view',
        instructions: 'Open a board and choose Calendar next to Board and List. Every card sits on its due date, and your filters still apply. On a phone, open View to switch.',
      },
      {
        title: 'Checklists on cards',
        instructions: 'Open a card and choose Add a checklist, or Add checklist if it already has a description. Type an item, press Enter, then save. Ticking a box saves right away, and the board shows how many are done.',
      },
      {
        title: 'Links to GitHub, Figma and other tools',
        instructions: 'Open a card, choose Add link, and paste a link to a pull request, a design, a document or any web page. Flowboard names the tool for you.',
      },
      {
        title: 'Figma preview',
        instructions: 'On a card with a Figma link, choose Show preview to see the design without leaving the card. Private files need a Figma sign-in.',
      },
      {
        title: 'Alerts for new work and due dates',
        instructions: 'Your Inbox tells you when someone assigns you a card, the day before it is due, and on the day.',
      },
      {
        title: 'Search everything',
        instructions: 'Press Cmd+K on a Mac or Ctrl+K on Windows, or choose Search in the sidebar, to find boards, projects and cards.',
      },
      {
        title: 'Board templates',
        instructions: 'When you create a board, pick a template to start with columns that fit your kind of work.',
      },
      {
        title: 'New sidebar',
        instructions: 'Your boards are now listed under the project. Choose New card, or press N, to add a card from anywhere on a board.',
      },
      {
        title: 'Drag cards on your phone',
        instructions: 'Press and hold a card, then drag it to another place or column.',
      },
      {
        title: 'Copy a card key or branch name',
        instructions: 'Open a card, then the menu with three dots. Copy branch name gives your developers a ready name such as flo-42-fix-login.',
      },
    ],
  },
  {
    id: 'card-workflow',
    title: 'Card workflow improvements',
    features: [
      {
        title: 'Mark as duplicate',
        instructions: 'As an Owner or Project Manager with board access, open the card, choose Mark as duplicate, and select the original on the same board. Open Duplicates from the board menu with three dots to find the card again or reopen it. Its comments and attachments stay with it.',
      },
      {
        title: 'Personal saved views',
        instructions: 'Set your board filters, open View, and name the view. Pick that name later to restore the filters. Views are saved in this browser.',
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
        instructions: 'Open a card, choose Add link, then enter a Google Drive link and save the card. Teammates need access to the file in Google Drive.',
      },
      {
        title: 'Create cards from Claude',
        instructions: 'Open Settings → Integrations and follow the steps to connect Claude. In Claude, name the target board and column and give the card a title. Add a priority, due date, or description when needed. When you allow moving, commenting and assigning, Claude can also move cards, add plain-text comments (up to 2,000 characters), and assign or unassign one person on cards you can edit.',
      },
      {
        title: 'Images, comments, and activity',
        instructions: 'Open a card to attach a screenshot with Add image, post a comment, or mention a teammate with @. Open Activity to see the card’s history.',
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
        <button type="button" className="btn sm" onClick={() => takeTour('welcome')}>Take the tour</button>
      </header>
      <div className="panel-body release-notes">
        {releases.map((release) => {
          const { id } = release;
          return (
          <article key={release.id} className="release-notes-entry" aria-labelledby={`release-${release.id}`}>
            <div className="release-notes-heading">
              <h3 id={`release-${release.id}`}>{release.title}</h3>
              {release.date && <time dateTime={release.date.iso}>{release.date.label}</time>}
              {id === 'sidebar-and-walkthrough'
                ? <button type="button" className="btn sm" onClick={() => window.dispatchEvent(new Event('start-practice'))}>Start walkthrough</button>
                : <button type="button" className="btn sm" aria-label={`Show me: ${release.title}`} onClick={() => takeTour(id)}>Show me</button>}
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
          );
        })}
      </div>
    </section>
  );
}
