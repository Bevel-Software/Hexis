import { describe, expect, it } from 'vitest';
import { FileRoute, KbMarkdownView, SpacesProvider } from '@bevel-software/platform-core-frontend';

/**
 * The components of core's modules that a distribution mounts, imported as it
 * does: from the package by name, through its export map. What each one does
 * is its own suite's to say.
 */
describe('the package’s public entry', () => {
  it.each(Object.entries({ FileRoute, KbMarkdownView, SpacesProvider }))('exports %s', (name, component) => {
    expect(component).toBeTypeOf('function');
    expect(component.name).toBe(name);
  });
});
