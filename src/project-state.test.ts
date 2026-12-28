import { describe, expect, it } from 'vitest';
import { ProjectStore } from './project-state';

describe('project settings', () => {
  it('defaults to one support line per detached island', () => {
    expect(new ProjectStore().snapshot.settings.bridgeCount).toBe(1);
  });
});

describe('caption worker result protection', () => {
  it('never lets an older caption result replace a newer editable caption', () => {
    const store = new ProjectStore();
    const olderVersion = store.snapshot.version;
    store.update({ settings: { caption: 'NEW' }, stencil: undefined });
    const applied = store.applyStencil({ kind: 'stencil', version: olderVersion, isValid: false, message: 'old caption failed' });
    expect(applied).toBe(false);
    expect(store.snapshot.settings.caption).toBe('NEW');
    expect(store.snapshot.stencil).toBeUndefined();
  });
});

describe('bundled blank-card layout defaults', () => {
  it('places the artwork square above the footer caption area', () => {
    const { settings } = new ProjectStore().snapshot;

    expect(settings).toMatchObject({
      artworkLeft: 6.479,
      artworkRight: 6.479,
      artworkTop: 5.864,
      artworkBottom: 33.029,
      captionHorizontalAlignment: 'center',
      captionVerticalAlignment: 'center',
      captionLeft: 6.479,
      captionTop: 80.853,
      captionRight: 81.468,
      captionBottom: 113.882,
    });
  });
});

it('keeps pending worker results valid across material color edits', () => {
  const store = new ProjectStore();
  const { version, settings } = store.snapshot;
  expect(settings).toMatchObject({ outlineEnabled: false, outlineWidth: 1 });
  store.setColor('accentColor', '#123456');
  expect(store.applyStencil({ kind: 'stencil', version, isValid: true, message: 'ready' })).toBe(true);
  expect(store.snapshot.settings.accentColor).toBe('#123456');
});

it('applies outline edits made while waiting for artwork without cancelling import', () => {
  const store = new ProjectStore();
  const { version } = store.update({ artwork: undefined, stencil: undefined });
  store.setPendingSettings({ outlineEnabled: true, outlineWidth: 0.8 });
  expect(store.applyArtwork({ kind: 'artwork', version, isValid: true, message: 'ready' })).toBe(true);
  expect(store.snapshot.settings.outlineWidth).toBe(0.8);
});
