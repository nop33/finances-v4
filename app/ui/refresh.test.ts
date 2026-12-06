import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ICON_PATHS } from './lucide.js';
import { refreshToNewestBuild } from './refresh.js';

test('refresh-cw is vendored from Lucide', () => {
  assert.match(ICON_PATHS['refresh-cw'], /M21 3v5h-5/);
});

test('refreshToNewestBuild reloads when no service worker is registered', async () => {
  const events: string[] = [];
  await refreshToNewestBuild({
    getRegistration: async () => undefined,
    onControllerChange: () => {
      events.push('listen');
    },
    reload: () => {
      events.push('reload');
    }
  });
  assert.deepEqual(events, ['reload']);
});

test('refreshToNewestBuild updates then reloads when no worker is waiting', async () => {
  const events: string[] = [];
  await refreshToNewestBuild({
    getRegistration: async () => ({
      update: async () => {
        events.push('update');
      },
      waiting: null
    }),
    onControllerChange: () => {
      events.push('listen');
    },
    reload: () => {
      events.push('reload');
    }
  });
  assert.deepEqual(events, ['update', 'reload']);
});

test('refreshToNewestBuild skipWaits a waiting worker and reloads on controllerchange', async () => {
  const events: string[] = [];
  let onChange: (() => void) | undefined;
  await refreshToNewestBuild({
    getRegistration: async () => ({
      update: async () => {
        events.push('update');
      },
      waiting: {
        postMessage: (message: unknown) => {
          events.push(`message:${String(message)}`);
        }
      }
    }),
    onControllerChange: (handler) => {
      events.push('listen');
      onChange = handler;
    },
    reload: () => {
      events.push('reload');
    }
  });
  assert.deepEqual(events, ['update', 'listen', 'message:skipWaiting']);
  onChange?.();
  assert.deepEqual(events, ['update', 'listen', 'message:skipWaiting', 'reload']);
});
