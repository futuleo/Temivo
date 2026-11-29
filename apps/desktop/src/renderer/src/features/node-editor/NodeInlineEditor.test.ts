import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createTopicMap } from '@temivo/core';
import { createNodeDraft } from '../../entities/map';
import { NodeInlineEditor } from './NodeInlineEditor';

describe('inline shared-draft presentation without a DOM', () => {
  it('escapes full draft text, labels explicit all-fields Apply and nondestructive Cancel, and gates clean or blocked Apply', () => {
    const draft = createNodeDraft(createTopicMap('map', 'node', '<script>unsafe()</script>'), 'node');
    const callbacks = { onChange: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    const clean = renderToStaticMarkup(createElement(NodeInlineEditor, { draft, draftStale: false, disabled: false, ...callbacks }));
    expect(clean).toContain('aria-label="Inline node editor"');
    expect(clean).toContain('&lt;script&gt;');
    expect(clean).not.toContain('<script>');
    expect(clean).toContain('Apply includes all Node details draft fields.');
    expect(clean).toContain('Cancel / Esc keeps your draft.');
    expect(clean).toContain('disabled="">Apply draft');
    const dirty = { ...draft, fields: { ...draft.fields, description: 'Other field changed' } };
    const enabled = renderToStaticMarkup(createElement(NodeInlineEditor, { draft: dirty, draftStale: false, disabled: false, ...callbacks }));
    expect(enabled).not.toContain('disabled=""');
    const stale = renderToStaticMarkup(createElement(NodeInlineEditor, { draft, draftStale: true, disabled: true, ...callbacks }));
    expect(stale).toContain('Saved fields changed. Review before applying.');
    expect(stale).toContain('disabled="">Review &amp; apply');
    for (const callback of Object.values(callbacks)) expect(callback).not.toHaveBeenCalled();
  });
});
