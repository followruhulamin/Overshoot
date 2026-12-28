// The parts of the window that take turns: home, script, edit and review.

const views = {};
let current = 'starting';

/** @param view { enter, leave, key, menu, drop }, each of them only when it needs it */
export const register = (name, view) => (views[name] = view);
export const viewNow = () => current;
export const actOf = (name) => views[current]?.[name];

export async function show(name) {
  if (name === current) return;
  const old = views[current];
  current = name;
  document.body.dataset.view = name;
  for (const tab of document.querySelectorAll('#tabs button')) tab.ariaSelected = String(tab.dataset.tab === name);
  await old?.leave?.();
  if (current === name) await views[name]?.enter?.();
}
