export type RefreshRegistration = {
  update: () => Promise<unknown>;
  waiting: { postMessage: (message: unknown) => void } | null;
};

export async function refreshToNewestBuild(opts: {
  getRegistration: () => Promise<RefreshRegistration | undefined>;
  onControllerChange: (handler: () => void) => void;
  reload: () => void;
}): Promise<void> {
  const registration = await opts.getRegistration();
  if (registration) {
    await registration.update();
    if (registration.waiting) {
      opts.onControllerChange(() => {
        opts.reload();
      });
      registration.waiting.postMessage('skipWaiting');
      return;
    }
  }
  opts.reload();
}
