import { useId, useLayoutEffect, useRef } from 'react';
import { isDraftDirty } from '../../entities/map';
import type { NodeEditorProps } from './index';

export function NodeInlineEditor({
  draft, draftStale, disabled, onChange, onApply, onClose,
}: Pick<NodeEditorProps, 'draft' | 'draftStale' | 'disabled' | 'onChange' | 'onApply'> & { onClose(): void }) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  return <form className="node-inline-editor" aria-label="Inline node editor"
    onSubmit={(event) => { event.preventDefault(); onApply(); }}
    onKeyDown={(event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    }}>
    <label htmlFor={id}>Node text</label>
    <textarea ref={input} id={id} value={draft.fields.text} rows={2}
      onChange={(event) => onChange({ ...draft.fields, text: event.target.value })} />
    <p className="help">{draftStale ? 'Saved fields changed. Review before applying.' : 'Apply includes all Node details draft fields.'}</p>
    <div className="actions">
      <button type="submit" className="primary" disabled={disabled || (!isDraftDirty(draft) && !draftStale)}>{draftStale ? 'Review & apply…' : 'Apply draft'}</button>
      <button type="button" onClick={onClose}>Cancel editing</button>
    </div>
    <span className="help">Cancel / Esc keeps your draft. Reset explicitly in Node details.</span>
  </form>;
}
