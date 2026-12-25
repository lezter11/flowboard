import { OPEN_SEARCH_EVENT } from './search-palette';

/** Small messages between the sidebar and whatever page is open. */
export { OPEN_SEARCH_EVENT } from './search-palette';
/** Cancelable: the open board calls preventDefault() when it has opened its own new-card form. */
export const NEW_CARD_EVENT = 'flowboard:new-card';

export const openSearch = () => window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT));
/** True when the page on screen took care of it. */
export const requestNewCard = (): boolean => !window.dispatchEvent(new CustomEvent(NEW_CARD_EVENT, { cancelable: true }));
