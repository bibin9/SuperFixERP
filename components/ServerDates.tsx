/**
 * Marker for the list's date filter (ListTools): the heading of the date column the server filters on with ?from= and
 * ?to= (lib/list-dates.ts). Filtering on that column reloads the list from the server, so the dates cover its whole
 * history and not only the block of rows on the screen.
 */
export function ServerDates({ col }: { col: string }) {
  return <span hidden data-server-dates={col} />;
}
