// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one first-party script of the hosted pages (spec 7.1: script-src 'self').
// On the waiting page it asks the flow's status every two seconds and reloads
// the flow page as soon as there is something to show. Without JavaScript the
// page's meta refresh does the same, only slower. `location.replace` keeps the
// waiting page out of the history.

const main = document.querySelector<HTMLElement>('main[data-status]');
const statusUrl = main?.dataset.status;
const pageUrl = main?.dataset.page;

if (statusUrl && pageUrl) {
  const poll = async (): Promise<void> => {
    try {
      const res = await fetch(statusUrl, { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok && ((await res.json()) as { done?: unknown }).done === true) {
        location.replace(pageUrl);
        return;
      }
    } catch {
      // A network hiccup: try again on the next tick; the meta refresh stays as a fallback.
    }
    setTimeout(poll, 2000);
  };
  setTimeout(poll, 2000);
}
