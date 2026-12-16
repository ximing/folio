import { Button, Input } from './controls.js';
import { X } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { parseTagInput } from '../lib/format.js';

interface TagInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  disabled?: boolean;
}

export function TagInput({
  value,
  onChange,
  placeholder = '输入标签后按回车或逗号添加（可留空）',
  suggestions = [],
  disabled = false,
}: TagInputProps) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const commitDraft = (raw: string) => {
    if (!raw.trim()) {
      setDraft('');
      return;
    }
    const merged = parseTagInput(raw, value);
    onChange(merged);
    setDraft('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      commitDraft(draft);
    } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const removeTag = (target: string) => {
    onChange(value.filter((t) => t !== target));
  };

  const unusedSuggestions = suggestions
    .filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase()))
    .slice(0, 8);

  return (
    <div>
      <div
        className="tag-input-box"
        onClick={() => inputRef.current?.focus()}
      >
        {value.map((tag) => (
          <span key={tag} className="chip chip-active">
            {tag}
            {!disabled && (
              <Button
                type="button"
                className="tag-chip-remove"
                aria-label={`移除标签 ${tag}`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeTag(tag);
                }}
              >
                <X size={12} />
              </Button>
            )}
          </span>
        ))}
        <Input
          ref={inputRef}
          type="text"
          className="tag-input-field"
          value={draft}
          disabled={disabled || value.length >= 20}
          placeholder={value.length === 0 ? placeholder : '继续添加标签…'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => commitDraft(draft)}
        />
      </div>
      {unusedSuggestions.length > 0 && !disabled && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
          {unusedSuggestions.map((tag) => (
            <Button
              key={tag}
              type="button"
              className="chip chip-clickable"
              onClick={() => onChange(parseTagInput(tag, value))}
            >
              + {tag}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
