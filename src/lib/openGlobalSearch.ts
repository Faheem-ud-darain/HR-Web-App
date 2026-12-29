// Lets any part of the page open the search dialog, which lives in the top bar.
export const OPEN_SEARCH_EVENT = 'dc:open-search';

export function openGlobalSearch() {
  window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
}
