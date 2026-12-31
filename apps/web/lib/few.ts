/** Like `Promise.all` over a list, but five at a time: each card is two requests to Vibed, which everyone here shares. */
export async function fewAtOnce<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  for (let i = 0; i < items.length; i += 5) done.push(...(await Promise.all(items.slice(i, i + 5).map(work))));
  return done;
}
