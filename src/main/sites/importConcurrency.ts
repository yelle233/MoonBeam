// One worker per import. HTTP transport enforces downloadSlots on live requests,
// while orderLookahead keeps slow images from stalling downstream page fetches.
export const downloadSlots = 48;
export const orderLookahead = downloadSlots * 8;

export function limitActive(limit: number) {
  let active = 0;
  const high: (() => void)[] = [];
  const normal: (() => void)[] = [];
  return async function run<T>(work: () => Promise<T>, priority = 1): Promise<T> {
    if (active === limit) {
      await new Promise<void>((resolve) => (priority === 0 ? high : normal).push(resolve));
    } else active++;
    try {
      return await work();
    } finally {
      const next = high.shift() ?? normal.shift();
      if (next)
        next(); // transfer this slot to the next waiter
      else active--;
    }
  };
}

// Prepare ahead, but publish in input order. Do not fetch the entire site into
// memory or let pending file operations outlive the import on failure.
export async function inOrder<T, R>(
  items: readonly T[],
  width: number,
  prepare: (item: T) => Promise<R>,
  publish: (result: R, item: T, index: number) => void | Promise<void>,
) {
  const pending: Promise<R>[] = [];
  let scheduled = 0;
  try {
    for (let i = 0; i < items.length; i++) {
      while (scheduled < items.length && pending.length < width) {
        const work = prepare(items[scheduled++]);
        void work.catch(() => {}); // observed in order, including an early rejection later in the window
        pending.push(work);
      }
      const result = await pending.shift()!;
      await publish(result, items[i], i);
    }
  } finally {
    await Promise.allSettled(pending);
  }
}

// The worker queue and the system proxy resolver do not accept a signal themselves.
export function waitWithSignal<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
