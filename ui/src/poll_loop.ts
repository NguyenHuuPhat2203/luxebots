export type PollLoop = {
  task: () => unknown;
  periodMs: number;
  isHidden: () => boolean;
};

export function startPollLoop({ task, periodMs, isHidden }: PollLoop): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  const schedule = (): void => {
    if (!isStopped) timer = setTimeout(() => void run(), periodMs);
  };
  const run = async (): Promise<void> => {
    try {
      if (!isHidden()) await task();
    } finally {
      schedule();
    }
  };
  schedule();
  return (): void => {
    isStopped = true;
    clearTimeout(timer);
  };
}
