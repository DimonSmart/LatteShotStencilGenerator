/// <reference types="vite/client" />

import { describe, expect, it } from 'vitest';
import mainSource from './main.ts?raw';

describe('bridge controls', () => {
  it('does not permit a bridge width below the 0.8 mm manufacturability minimum', () => {
    expect(mainSource).toContain('<input data-setting="bridgeWidth" type="number" min="0.8" step="0.1" value="0.8" />');
  });

  it('offers one through eight supports per island and regenerates geometry when the count changes', () => {
    expect(mainSource).toContain('<input data-setting="bridgeCount" type="number" min="1" max="8" step="1" value="1" />');
    expect(mainSource).toContain('worker.generateStencil(state)');
    expect(mainSource).toContain('data-setting="outlineEnabled" type="checkbox"');
    expect(mainSource).toContain('data-setting="outlineWidth" type="number"');
  });

  it('shows the actual bridge result and shortfall next to bridge controls', () => {
    expect(mainSource).toContain('id="bridge-result"');
    expect(mainSource).toContain('could not fit all');
    expect(mainSource).toContain('Generated ${actualCount} bridge');
    expect(mainSource).toContain("stage: 'bridge-generation'");
  });
});

describe('caption controls', () => {
  it('offers centered-by-default horizontal and vertical alignment inside a caption rectangle', () => {
    expect(mainSource).toContain('data-setting="captionHorizontalAlignment" type="radio"');
    expect(mainSource).toContain('value="center" checked');
    expect(mainSource).toContain('data-setting="captionVerticalAlignment"');
    expect(mainSource).toContain('<option value="center" selected>Center</option>');
    expect(mainSource).toContain('data-setting="captionLeft"');
    expect(mainSource).toContain('data-setting="captionTop"');
    expect(mainSource).toContain('data-setting="captionRight"');
    expect(mainSource).toContain('data-setting="captionBottom"');
  });

  it('builds the font picker from the bundled font catalog', () => {
    expect(mainSource).toContain('bundledFonts.map');
    expect(mainSource).toContain('captionFontOptions');
  });

  it('shows caption validation next to the field and retains only the last valid preview', () => {
    expect(mainSource).toContain('id="caption-error"');
    expect(mainSource).toContain('lastValidStencil');
    expect(mainSource).toContain("previewPanel.classList.toggle('is-stale', showingLastValid)");
    expect(mainSource).toContain('Preview shows the last valid result; fix the error before export.');
  });
});

describe('workspace layout', () => {
  it('keeps artwork placement controls compact with reset in the same row', () => {
    expect(mainSource).toContain('class="placement-controls"');
    expect(mainSource).toContain('<button id="reset-artwork" class="secondary-action" type="button">Reset to fit</button>');
  });

  it('marks every millimetre input as a compact measurement field', () => {
    const millimetreLabels = mainSource.split('\n').filter((line) => line.includes('(mm) <input'));
    expect(millimetreLabels).toHaveLength(14);
    expect(millimetreLabels.every((line) => line.includes('class="measurement-field"'))).toBe(true);
    expect(mainSource.match(/class="compact-measurement-row"/g)).toHaveLength(2);
  });

  it('keeps repeated margin and caption wording in group headings instead of field labels', () => {
    expect(mainSource).toContain('<h3>Artwork margins</h3>');
    expect(mainSource).toContain('<h3>Caption placement</h3>');
    expect(mainSource).not.toContain('Left margin (mm)');
    expect(mainSource).not.toContain('Right margin (mm)');
    expect(mainSource).not.toContain('Caption Left (mm)');
    expect(mainSource).not.toContain('Caption Right (mm)');
  });

  it('keeps the normal preview compact and independent from the controls height', () => {
    expect(mainSource).toContain('class="preview preview-compact"');
    expect(mainSource).toContain('id="expand-preview"');
  });

  it('keeps advanced placement and bridge controls available behind closed details elements', () => {
    expect(mainSource).toContain('<details id="advanced-placement" class="panel accordion">');
    expect(mainSource).toContain('<details id="bridges-materials" class="panel accordion">');
    expect(mainSource).toContain('data-setting="artworkLeft"');
    expect(mainSource).toContain('data-setting="captionEmbossHeight"');
  });

  it('supports expanding and restoring the existing preview, including Escape', () => {
    expect(mainSource).toContain('id="expand-preview"');
    expect(mainSource).toContain("previewPanel.classList.toggle('is-expanded', expanded)");
    expect(mainSource).toContain("event.key === 'Escape'");
    expect(mainSource).toContain("expanded ? 'Close preview' : 'Expand preview'");
  });

  it('preserves the existing export button ids', () => {
    expect(mainSource).toContain('id="export-stl"');
    expect(mainSource).toContain('id="export-3mf"');
  });
});


describe('preview coordinates', () => {
  it('anchors the preview origin to the source template even when generated geometry is displayed', () => {
    expect(mainSource).toContain("state.settings.accentColor, state.geometry?.isValid ? state.geometry.template : undefined");
  });
});

describe('project file cards', () => {
  it('replaces native file pickers with stateful labelled upload cards', () => {
    expect(mainSource).toContain('id="template-file-card"');
    expect(mainSource).toContain('id="artwork-file-card"');
    expect(mainSource).toContain('id="template-file-detail"');
    expect(mainSource).toContain('id="artwork-file-detail"');
    expect(mainSource).toContain('id="choose-template"');
    expect(mainSource).toContain('id="choose-artwork"');
    expect(mainSource).toContain('id="template" type="file" accept=".stl,.3mf" hidden');
    expect(mainSource).toContain('id="artwork" type="file" accept="image/svg+xml,.svg" hidden');
  });

  it('shows success only after validation, and displays import errors', () => {
    expect(mainSource).toContain("if (applied && result.kind === 'template')");
    expect(mainSource).toContain("if (applied && result.kind === 'artwork')");
    expect(mainSource).toContain("result.isValid ? 'ready' : 'error'");
    expect(mainSource).toContain("detail.textContent = presentation.detail");
    expect(mainSource).toContain("error.textContent = phase === 'error'");
  });

  it('does not allow a delayed bundled template to overwrite a manual selection', () => {
    expect(mainSource).toContain('userSelectedTemplate = true;');
    expect(mainSource).toContain('if (!userSelectedTemplate) return importTemplate(templateFile)');
  });
});
