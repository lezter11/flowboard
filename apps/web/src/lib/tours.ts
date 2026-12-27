export type TourStep = {
  target: string;
  title: string;
  body: string;
  editOnly?: boolean;
  manageOnly?: boolean;
  fallback?: string;
  fallbackBody?: string;
};

const boards = {
  target: 'boards',
  title: 'Your boards',
  body: 'Choose a board under your project. In Board options, choose Pin board to keep it above Projects.',
  fallback: 'navigation',
  fallbackBody: 'Open the menu and choose a board under your project. Use Board options to pin it above Projects.',
};
const search = {
  target: 'search',
  title: 'Search everywhere',
  body: 'Choose Search to find a project, board or card by name.',
  fallback: 'navigation',
  fallbackBody: 'Open the menu and choose Search to find a project, board or card by name.',
};
const inbox = {
  target: 'inbox',
  title: 'Your Inbox',
  body: 'Open Inbox to see new assignments, mentions and due dates.',
  fallback: 'navigation',
  fallbackBody: 'Open the menu and choose Inbox to see new assignments, mentions and due dates.',
};
const view = {
  target: 'layout',
  fallback: 'view',
  fallbackBody: 'Open View and choose Calendar to see cards on their due dates.',
  title: 'Plan by date',
  body: 'Choose Calendar to see cards on their due dates.',
};

export const tours = {
  welcome: [
    {
      target: 'create-project',
      title: 'Your first project',
      body: 'Choose New project and give it a name. A project keeps related boards together.',
    },
    {
      target: 'create-board',
      title: 'Your first board',
      body: 'Choose New board to give your cards a home. Pick a template to get a set of columns.',
    },
    boards,
    {
      target: 'new-card',
      title: 'Add work',
      body: 'Choose New card in the sidebar or Add card on a phone. Give the task a title and choose a priority.',
      editOnly: true,
    },
    {
      target: 'card',
      title: 'Inside a card',
      body: 'Open a card to see its status, who’s working on it, its due date and any checklist.',
    },
    {
      target: 'move',
      title: 'Move a card',
      body: 'Drag a card to another column to change its status. Or choose Move and pick a new spot.',
      editOnly: true,
    },
    {
      target: 'filter',
      title: 'Find a smaller set',
      body: 'Choose Filter to see one person’s work. Use the layout buttons in the toolbar for Board, List or Calendar. On a phone, open View.',
    },
    search,
    inbox,
  ],
  'plan-and-link': [
    view,
    {
      target: 'card',
      title: 'Checklists and links',
      body: 'Open a card to follow its checklist and links. Choose Show preview on a Figma link to see the design.',
    },
    search,
    inbox,
  ],
  'card-workflow': [
    {
      target: 'filter',
      title: 'Pick the cards you need',
      body: 'Choose Filter and select a person, priority or due date to narrow the board.',
    },
    {
      target: 'view',
      title: 'Keep your filters',
      body: 'Open View and name your current filters. Choose that name later in this browser to use them again.',
    },
    {
      target: 'new-card',
      title: 'Give someone a task',
      body: 'Start a card and choose teammates under Assignees. The card will appear in their Inbox.',
      editOnly: true,
    },
    {
      target: 'card',
      title: 'Spot repeated work',
      body: 'Open a card and choose Mark as duplicate to point to the original card on this board.',
      manageOnly: true,
    },
  ],
  'board-management': [
    {
      target: 'overview',
      title: 'See all your boards',
      body: 'Choose Overview for this project’s boards. Choose All projects beside Projects for the full list.',
      fallback: 'navigation',
      fallbackBody: 'Open the menu and choose Overview to see the boards in this project.',
    },
    boards,
    {
      target: 'create-board',
      title: 'Make another board',
      fallback: 'navigation',
      fallbackBody: 'Open the menu and choose New board to give your project another set of columns.',
      body: 'Choose New board. Check the project name in the heading before you create the board.',
      manageOnly: true,
    },
  ],
  collaboration: [
    {
      target: 'card',
      title: 'Follow the conversation',
      body: 'Open a card to read comments and see shared images. Check its history to see what changed.',
    },
    {
      target: 'activity',
      title: 'Catch up with the team',
      body: 'Choose Activity to see recent changes across the project.',
      fallback: 'navigation',
      fallbackBody: 'Open the menu and choose Activity to see recent changes across the project.',
    },
    // The sidebar shows Import and Trash only to people who may use them.
    {
      target: 'import',
      title: 'Bring work in from Excel',
      body: 'Choose Import and download the template. You can review your cards before adding them.',
    },
    {
      target: 'trash',
      title: 'Recover a card',
      body: 'Choose Trash to find recently deleted cards. You have 24 hours to restore a card.',
    },
  ],
} satisfies Record<string, readonly TourStep[]>;

export type TourId = keyof typeof tours;

export function takeTour(id: TourId) {
  window.dispatchEvent(new CustomEvent('take-tour', { detail: id }));
}
